// tla-gate check: snapshot the spec files, then run everystate on that snapshot.
// The fixtures use the gate's own model, so the extension checks its own design.
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Guard } from "../tla-gate-lib/config.ts";
import { canCapMemory, memoryMax, runCheck, snapshot, workerCount } from "../tla-gate-lib/check.ts";

const model = join(dirname(fileURLToPath(import.meta.url)), "../tla-gate-lib/model/TlaGate.tla");

const cfg = (k: number, m: number, batchAware: boolean) =>
	`SPECIFICATION Spec\nCONSTANTS\n  K = ${k}\n  MaxMessages = ${m}\n  BatchAware = ${batchAware ? "TRUE" : "FALSE"}\n  TranslateIsSpec = ${batchAware ? "TRUE" : "FALSE"}\nINVARIANTS TypeOK NoUncheckedCodeWrite\nCHECK_DEADLOCK FALSE\n`;

function guard(config: string): Guard {
	const cwd = mkdtempSync(join(tmpdir(), "tla-gate-check-"));
	mkdirSync(join(cwd, "specs"));
	copyFileSync(model, join(cwd, "specs/TlaGate.tla"));
	writeFileSync(join(cwd, "specs/TlaGate.cfg"), config);
	return { name: "TlaGate", spec: join(cwd, "specs/TlaGate.tla"), config: join(cwd, "specs/TlaGate.cfg"), code: ["src/**"] };
}

describe("snapshot", () => {
	it("holds every .tla and .cfg file of the spec folder", () => {
		const g = guard(cfg(2, 2, true));
		writeFileSync(join(dirname(g.spec), "Helper.tla"), "---- MODULE Helper ----\n====\n");
		expect(Object.keys(snapshot(g).files).sort()).toEqual(["Helper.tla", "TlaGate.cfg", "TlaGate.tla"]);
	});

	it("gets a new hash when a spec file changes, and keeps it for other files", () => {
		const g = guard(cfg(2, 2, true));
		const first = snapshot(g).hash;
		expect(snapshot(g).hash).toBe(first);
		writeFileSync(join(dirname(g.spec), "README.md"), "notes");
		expect(snapshot(g).hash).toBe(first);
		writeFileSync(g.config, cfg(2, 2, false));
		expect(snapshot(g).hash).not.toBe(first);
	});
});

describe("runCheck", () => {
	it("passes the batch-aware gate", async () => {
		const r = await runCheck(snapshot(guard(cfg(2, 2, true))));
		expect(r.status, r.message).toBe("ok");
		expect(r.distinct).toBeGreaterThan(1000);
	});

	it("finds the race in the naive gate, with a trace", async () => {
		const r = await runCheck(snapshot(guard(cfg(2, 2, false))));
		expect(r.status).toBe("invariant");
		expect(r.name).toBe("NoUncheckedCodeWrite");
		expect(r.trace?.length).toBeGreaterThan(1);
	});

	// The model's `seen`: a pass is for the files that the check read.
	it("checks the snapshot, not the files on disk", async () => {
		const g = guard(cfg(2, 2, true));
		const snap = snapshot(g);
		writeFileSync(g.spec, "this is not TLA+");
		const r = await runCheck(snap);
		expect(r.status).toBe("ok");
		expect(snapshot(g).hash).not.toBe(snap.hash);
	});

	it("reports a parse error", async () => {
		const g = guard(cfg(2, 2, true));
		writeFileSync(g.spec, "---- MODULE TlaGate ----\nBroken ==\n====\n");
		const r = await runCheck(snapshot(g));
		expect(r.status).toBe("error");
		expect(r.message).toBeTruthy();
	});

	it("stops at the timeout", async () => {
		const started = Date.now();
		const r = await runCheck(snapshot(guard(cfg(3, 3, true))), { timeoutMs: 300 });
		expect(r.status).toBe("timeout");
		expect(Date.now() - started).toBeLessThan(5000);
	});

	it("stops when the signal aborts", async () => {
		const ac = new AbortController();
		setTimeout(() => ac.abort(), 200);
		const r = await runCheck(snapshot(guard(cfg(3, 3, true))), { signal: ac.signal });
		expect(r.status).toBe("aborted");
	});
});

// A check must not take every core: half the cores as workers (TLA_GATE_WORKERS
// sets another number), and the child runs at nice 10 so the desktop stays quick.
describe("CPU limit", () => {
	afterEach(() => vi.unstubAllEnvs());

	it("uses half the cores, at least 1", () => {
		expect(workerCount({}, 16)).toBe(8);
		expect(workerCount({}, 3)).toBe(1);
		expect(workerCount({}, 1)).toBe(1);
	});

	it("takes TLA_GATE_WORKERS when it is a positive whole number", () => {
		expect(workerCount({ TLA_GATE_WORKERS: "3" }, 16)).toBe(3);
		expect(workerCount({ TLA_GATE_WORKERS: "0" }, 16)).toBe(8);
		expect(workerCount({ TLA_GATE_WORKERS: "abc" }, 16)).toBe(8);
		expect(workerCount({ TLA_GATE_WORKERS: "2.5" }, 16)).toBe(8);
	});

	// The fake binary prints its nice value and its arguments as the check message.
	const fakeBin = () => {
		const bin = join(mkdtempSync(join(tmpdir(), "tla-gate-bin-")), "everystate");
		writeFileSync(bin, `#!/bin/sh\nprintf '{"status":"ok","message":"%s|%s"}' "$(ps -o ni= -p $$)" "$*"\n`);
		chmodSync(bin, 0o755);
		return bin;
	};

	it.skipIf(process.platform === "win32")("runs everystate at nice 10 with half the cores", async () => {
		const r = await runCheck(snapshot(guard(cfg(1, 1, true))), { bin: fakeBin() });
		const [nice, args] = (r.message ?? "").split("|");
		expect(Number(nice)).toBe(10);
		expect(args).toContain(`-workers ${workerCount(process.env, availableParallelism())}`);
		expect(args).not.toContain("auto");
	});

	it.skipIf(process.platform === "win32")("passes TLA_GATE_WORKERS to everystate", async () => {
		vi.stubEnv("TLA_GATE_WORKERS", "3");
		const r = await runCheck(snapshot(guard(cfg(1, 1, true))), { bin: fakeBin() });
		expect(r.message).toContain("-workers 3 ");
	});
});

// A large model must not fill the host RAM: a kernel OOM kill there once stopped the
// whole pi session. The check runs in a systemd scope with MemoryMax and no swap.
describe("memory limit", () => {
	afterEach(() => vi.unstubAllEnvs());

	it("caps at 8G, or at TLA_GATE_MEMORY_MAX when it is a valid size", () => {
		expect(memoryMax({})).toBe("8G");
		expect(memoryMax({ TLA_GATE_MEMORY_MAX: "4G" })).toBe("4G");
		expect(memoryMax({ TLA_GATE_MEMORY_MAX: "512M" })).toBe("512M");
		for (const bad of ["0", "abc", "-1G", "4 G", "4G; rm", ""]) expect(memoryMax({ TLA_GATE_MEMORY_MAX: bad })).toBe("8G");
	});

	const bin = (body: string) => {
		const p = join(mkdtempSync(join(tmpdir(), "tla-gate-bin-")), "everystate");
		writeFileSync(p, `#!/bin/sh\n${body}\n`);
		chmodSync(p, 0o755);
		return p;
	};
	// The fake binary prints the memory.max of its own cgroup.
	const cgroupMax = () => bin(`printf '{"status":"ok","message":"%s"}' "$(cat /sys/fs/cgroup$(cut -d: -f3 /proc/$$/cgroup)/memory.max)"`);

	it.skipIf(!canCapMemory())("runs everystate in a scope with the default cap", async () => {
		const r = await runCheck(snapshot(guard(cfg(1, 1, true))), { bin: cgroupMax() });
		expect(r.message).toBe(String(8 * 2 ** 30));
	});

	it.skipIf(!canCapMemory())("passes TLA_GATE_MEMORY_MAX to the scope", async () => {
		vi.stubEnv("TLA_GATE_MEMORY_MAX", "1G");
		const r = await runCheck(snapshot(guard(cfg(1, 1, true))), { bin: cgroupMax() });
		expect(r.message).toBe(String(2 ** 30));
	});

	it.skipIf(!canCapMemory())("says the model is too large when the cap kills it", async () => {
		vi.stubEnv("TLA_GATE_MEMORY_MAX", "50M");
		const r = await runCheck(snapshot(guard(cfg(1, 1, true))), { bin: bin(`exec python3 -c 'a = bytearray(300 << 20)'`) });
		expect(r.status).toBe("error");
		expect(r.message).toMatch(/memory cap of 50M/);
	});
});
