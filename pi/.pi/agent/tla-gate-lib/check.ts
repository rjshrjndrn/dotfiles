// Runs everystate (native binary, -json) on a snapshot of the spec files.
// The check runs in a temp folder that holds only the snapshot, so a pass is
// always for the files that were read (the `seen` variable of the model).
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { basename, dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Guard } from "./config.ts";
import { translatePlusCal } from "./engine.ts";

export type Snapshot = {
	hash: string;
	files: Record<string, string>; // file name -> text
	root: string; // file name of the root module
	config: string; // file name of the .cfg
};

export type CheckOutcome = {
	status: string; // everystate status, or "error" | "timeout" | "aborted"
	name?: string;
	message?: string;
	distinct?: number;
	depth?: number;
	trace?: unknown[];
};

const here = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_BIN = join(
	here,
	"node_modules/everystate/native",
	`${process.platform}-${process.arch}`,
	process.platform === "win32" ? "everystate.exe" : "everystate",
);

/** Every .tla and .cfg file in the spec folder, plus the config file. */
export function snapshot(guard: Guard): Snapshot {
	const dir = dirname(guard.spec);
	const files: Record<string, string> = {};
	for (const f of readdirSync(dir)) {
		if ([".tla", ".cfg"].includes(extname(f))) files[f] = readFileSync(join(dir, f), "utf8");
	}
	files[basename(guard.config)] = readFileSync(guard.config, "utf8");
	const h = createHash("sha256");
	for (const f of Object.keys(files).sort()) h.update(`${f}\0${files[f]}\0`);
	return { hash: h.digest("hex"), files, root: basename(guard.spec), config: basename(guard.config) };
}

export type PlusCalIssue =
	| { file: string; problem: "stale" | "missing"; output: string }
	| { file: string; problem: "error"; errors: string[] };

// The translator fails on a module without an algorithm, so find the algorithm first.
const ALGORITHM = /--(fair\s+)?algorithm\b/;

/**
 * The .tla files of the snapshot whose TLA+ translation is not the translation of
 * their PlusCal. The model checker reads only the translation. In memory only:
 * the pcal CLI also writes the .cfg file and a .old file.
 */
export function plusCalIssues(snap: Snapshot): PlusCalIssue[] {
	const issues: PlusCalIssue[] = [];
	for (const [file, text] of Object.entries(snap.files)) {
		if (extname(file) !== ".tla" || !ALGORITHM.test(text)) continue;
		const r = translatePlusCal(text);
		if (r.output === null) issues.push({ file, problem: "error", errors: r.errors });
		else if (r.output !== text) issues.push({ file, problem: text.includes("BEGIN TRANSLATION") ? "stale" : "missing", output: r.output });
	}
	return issues;
}

/** Workers for one check: TLA_GATE_WORKERS if it is a positive whole number, else half the cores (at least 1). */
export function workerCount(env: Record<string, string | undefined> = process.env, cores = availableParallelism()): number {
	const n = env.TLA_GATE_WORKERS;
	if (n && /^[1-9][0-9]*$/.test(n)) return Number(n);
	return Math.max(1, Math.floor(cores / 2));
}

const NICE = 10; // a check runs at a lower priority, so the desktop stays quick

/** Memory cap for one check: TLA_GATE_MEMORY_MAX if it is a size like 512M or 4G, else 8G. */
export function memoryMax(env: Record<string, string | undefined> = process.env): string {
	const m = env.TLA_GATE_MEMORY_MAX;
	return m && /^[1-9][0-9]*[KMGT]?$/.test(m) ? m : "8G";
}

let capOk: boolean | undefined;
/** systemd-run can make a user scope here (Linux with a user session). Asked one time. */
export function canCapMemory(): boolean {
	if (capOk === undefined) {
		try {
			execFileSync("systemd-run", ["--user", "--scope", "-q", "true"], { stdio: "ignore", timeout: 10_000 });
			capOk = true;
		} catch {
			capOk = false;
		}
	}
	return capOk;
}

export async function runCheck(
	snap: Snapshot,
	opts: { bin?: string; timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<CheckOutcome> {
	if (opts.signal?.aborted) return { status: "aborted" };
	const dir = mkdtempSync(join(tmpdir(), "tla-gate-run-"));
	try {
		for (const [f, text] of Object.entries(snap.files)) writeFileSync(join(dir, f), text);
		return await new Promise<CheckOutcome>((done) => {
			const bin = opts.bin ?? DEFAULT_BIN;
			const args = ["-json", "-workers", String(workerCount()), "-config", snap.config, snap.root];
			const cap = process.platform !== "win32" && canCapMemory() ? memoryMax() : undefined;
			const nice = ["-n", String(NICE), bin, ...args];
			// systemd-run --scope and nice exec the binary, so the child PID stays the same and kill still stops it.
			// No systemd user session (macOS, a container): nice only, no memory cap.
			const child =
				process.platform === "win32"
					? spawn(bin, args, { cwd: dir })
					: cap
						? spawn("systemd-run", ["--user", "--scope", "-q", "--expand-environment=no", "-p", `MemoryMax=${cap}`, "-p", "MemorySwapMax=0", "nice", ...nice], { cwd: dir })
						: spawn("nice", nice, { cwd: dir });
			let out = "";
			let err = "";
			let stopped: CheckOutcome | undefined;
			const stop = (why: CheckOutcome) => {
				stopped ??= why;
				child.kill("SIGKILL");
			};
			const timer = opts.timeoutMs ? setTimeout(() => stop({ status: "timeout", message: `no result after ${opts.timeoutMs} ms` }), opts.timeoutMs) : undefined;
			const onAbort = () => stop({ status: "aborted" });
			opts.signal?.addEventListener("abort", onAbort, { once: true });
			child.stdout.setEncoding("utf8").on("data", (d) => (out += d));
			child.stderr.setEncoding("utf8").on("data", (d) => (err += d));
			child.on("error", (e) => {
				stopped ??= { status: "error", message: `cannot run ${opts.bin ?? DEFAULT_BIN}: ${e.message}` };
			});
			child.on("close", (code, signal) => {
				clearTimeout(timer);
				opts.signal?.removeEventListener("abort", onAbort);
				if (stopped) return done(stopped);
				// Not our kill (that sets stopped): the kernel stopped it at the cap.
				if (cap && signal === "SIGKILL") {
					return done({ status: "error", message: `everystate was stopped at the memory cap of ${cap}. Make the model constants smaller, or run it on a remote machine. TLA_GATE_MEMORY_MAX sets another cap.` });
				}
				try {
					const r = JSON.parse(out) as CheckOutcome & { status: string };
					if (r.status === "setup-error") return done({ status: "error", message: r.message });
					done({ status: r.status, name: r.name, message: r.message, distinct: r.distinct, depth: r.depth, trace: r.trace });
				} catch {
					done({ status: "error", message: `everystate exit ${code}: ${(err || out).trim().slice(0, 2000)}` });
				}
			});
		});
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}
