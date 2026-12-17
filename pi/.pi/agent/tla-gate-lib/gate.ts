// Gate decisions. The rules come from the batch-aware model (model/TlaGate.tla):
//   - block a code edit when the spec on disk has not passed (NoUncheckedCodeWrite)
//   - never allow a spec edit and a code edit of one guard in one message
import { lstatSync, readlinkSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, matchesGlob, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Guard } from "./config.ts";

export type Kind = "spec" | "code";
export type Match = { guard: Guard; kind: Kind };
// name: the key of the guard (the extension uses "<config folder>::<guard>").
// check: the exact tlc_check call that a block names.
// guard, dir: the guard name and its config folder, for block reasons.
export type Call = { name: string; kind: Kind; passed: boolean; check?: string; guard?: string; dir?: string };

const label = (c: Call) => `guard "${c.guard ?? c.name}"${c.dir ? ` (config folder ${c.dir})` : ""}`;
export type Decision = { allow: true } | { allow: false; reason: string };

/** The path that pi's edit and write tools use (resolveToCwd in pi's path-utils). */
export function toolPath(path: string, cwd: string): string {
	let p = path.replace(/[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g, " ");
	if (p.startsWith("@")) p = p.slice(1);
	if (p === "~") p = homedir();
	else if (p.startsWith("~/")) p = join(homedir(), p.slice(2));
	else if (p.startsWith("file://")) p = fileURLToPath(p);
	return resolve(cwd, p);
}

const MAX_HOPS = 40; // Linux follows at most 40 links in one path

/**
 * The real path through symlinks: the file that fs.writeFile changes. For a file that
 * does not exist yet, use its nearest folder that exists. A dangling link is followed
 * to its target, because writeFile creates the target. Throws on a link loop.
 */
export function realPath(abs: string, hops = 0): string {
	try {
		return realpathSync(abs);
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code === "ELOOP") throw new Error(`symlink loop at ${abs}`);
		const parent = dirname(abs);
		if (parent === abs) return abs;
		const here = join(realPath(parent, hops), basename(abs));
		let link: string;
		try {
			if (!lstatSync(here).isSymbolicLink()) return here;
			link = readlinkSync(here);
		} catch {
			return here;
		}
		if (hops >= MAX_HOPS) throw new Error(`symlink loop at ${abs}: more than ${MAX_HOPS} links`);
		return realPath(resolve(dirname(here), link), hops + 1);
	}
}

/** The guards that a file path belongs to, as spec file or as guarded code. Code globs are relative to base. */
export function classify(path: string, cwd: string, guards: Guard[], base = cwd): Match[] {
	const abs = realPath(toolPath(path, cwd));
	const rel = relative(realPath(resolve(base)), abs);
	const inBase = rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
	const matches: Match[] = [];
	for (const guard of guards) {
		const config = realPath(guard.config);
		const specDir = realPath(dirname(guard.spec));
		const specFile = abs === config || (dirname(abs) === specDir && [".tla", ".cfg"].includes(extname(abs)));
		if (specFile) matches.push({ guard, kind: "spec" });
		else if (inBase && guard.code.some((g) => matchesGlob(rel, g))) matches.push({ guard, kind: "code" });
	}
	return matches;
}

/** The last spec hash that passed, for each guard. Memory only. */
export class PassStore {
	private hashes = new Map<string, string>();
	record(name: string, hash: string): void {
		this.hashes.set(name, hash);
	}
	passed(name: string, hash: string): boolean {
		return this.hashes.get(name) === hash;
	}
}

/** The gate for one assistant message. Call reset() on each new turn. */
export class MessageGate {
	private allowed = new Set<string>();

	reset(): void {
		this.allowed.clear();
	}

	decide(calls: Call[]): Decision {
		for (const c of calls) {
			if (c.kind === "code" && !c.passed) {
				return { allow: false, reason: `The spec of ${label(c)} has not passed since its last change. Run ${c.check ?? "tlc_check"} first.` };
			}
			const other: Kind = c.kind === "code" ? "spec" : "code";
			if (this.allowed.has(`${c.name}:${other}`)) {
				return {
					allow: false,
					reason: `In ${label(c)}, this message already changes its ${other}. Edit the spec and the code in separate messages, and run tlc_check between them.`,
				};
			}
		}
		for (const c of calls) this.allowed.add(`${c.name}:${c.kind}`);
		return { allow: true };
	}
}
