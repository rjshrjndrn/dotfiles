// Gate decisions. The rules come from the batch-aware model (model/TlaGate.tla):
//   - block a code edit when the spec on disk has not passed (NoUncheckedCodeWrite)
//   - never allow a spec edit and a code edit of one guard in one message
import { dirname, extname, isAbsolute, matchesGlob, relative, resolve } from "node:path";
import type { Guard } from "./config.ts";

export type Kind = "spec" | "code";
export type Match = { guard: Guard; kind: Kind };
export type Call = { name: string; kind: Kind; passed: boolean };
export type Decision = { allow: true } | { allow: false; reason: string };

/** The guards that a file path belongs to, as spec file or as guarded code. */
export function classify(path: string, cwd: string, guards: Guard[]): Match[] {
	const abs = resolve(cwd, path);
	const rel = relative(cwd, abs);
	const inCwd = rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
	const matches: Match[] = [];
	for (const guard of guards) {
		const specFile = abs === guard.config || (dirname(abs) === dirname(guard.spec) && [".tla", ".cfg"].includes(extname(abs)));
		if (specFile) matches.push({ guard, kind: "spec" });
		else if (inCwd && guard.code.some((g) => matchesGlob(rel, g))) matches.push({ guard, kind: "code" });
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
				return { allow: false, reason: `The spec of guard "${c.name}" has not passed since its last change. Run tlc_check first.` };
			}
			const other: Kind = c.kind === "code" ? "spec" : "code";
			if (this.allowed.has(`${c.name}:${other}`)) {
				return {
					allow: false,
					reason: `Guard "${c.name}": this message already changes its ${other}. Edit the spec and the code in separate messages, and run tlc_check between them.`,
				};
			}
		}
		for (const c of calls) this.allowed.add(`${c.name}:${c.kind}`);
		return { allow: true };
	}
}
