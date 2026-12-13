/**
 * Named subagent sessions: one pi session file per parent session and name,
 * so a reviewer keeps its earlier rounds. Outside pi's session dir, so /resume
 * does not list the children.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

export type SessionInfo = { cwd: string; rounds: number; contextTokens: number };

const NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
const LARGE = 100_000;

/** The name becomes a file name: an error text when it is not safe. */
export const checkName = (name: string) =>
	NAME.test(name) ? undefined : `Bad session name "${name}": use 1-40 of a-z, 0-9 and "-", starting with a letter or digit.`;

export const sessionPath = (root: string, parentId: string, name: string) => path.join(root, parentId, `${name}.jsonl`);

/** The start directory, the rounds (user messages) and the context size of the last answer. */
export function readSession(file: string): SessionInfo | undefined {
	if (!existsSync(file)) return undefined;
	const info: SessionInfo = { cwd: "", rounds: 0, contextTokens: 0 };
	for (const line of readFileSync(file, "utf8").split("\n")) {
		let e: any;
		try {
			e = JSON.parse(line);
		} catch {
			continue; // empty, or cut when a child was killed while writing
		}
		if (e.type === "session") info.cwd = e.cwd ?? "";
		const m = e.type === "message" ? e.message : undefined;
		if (m?.role === "user") info.rounds++;
		if (m?.role === "assistant" && m.usage) info.contextTokens = (m.usage.input ?? 0) + (m.usage.cacheRead ?? 0) + (m.usage.cacheWrite ?? 0);
	}
	return info;
}

/** Shown before the answer, so a lost context is visible (a new session after /fork or a wrong name). */
export function sessionMarker(name: string, s: SessionInfo): string {
	const marker = `[${name}: ${s.rounds <= 1 ? "new" : `round ${s.rounds}`} · ctx ${Math.round(s.contextTokens / 1000)}k]`;
	return s.contextTokens >= LARGE ? `${marker} Large context: for a new topic, use a new session name.` : marker;
}
