/**
 * Named subagent sessions: one pi session file per parent session and name,
 * so a reviewer keeps its earlier rounds. Outside pi's session dir, so /resume
 * does not list the children.
 */
import { existsSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";

export type SessionInfo = { cwd: string; rounds: number; contextTokens: number };

const NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
const LARGE = 100_000;

/** The name becomes a file name: an error text when it is not safe. */
export const checkName = (name: string) =>
	NAME.test(name) ? undefined : `Bad session name "${name}": use 1-40 of a-z, 0-9 and "-", starting with a letter or digit.`;

/**
 * The session name for a call, or undefined for a throwaway child.
 * Default: one session for each model, so a later review round resumes it.
 * "none" asks for a throwaway child; so does a default name when the parent is not saved.
 * A busy default goes to the first free "-2", "-3", …; a busy explicit name stays (prepare gives the error).
 */
export function resolveSession(
	session: string | undefined,
	o: { model: string | undefined; parentSaved: boolean; busy?: (name: string) => boolean },
): string | undefined {
	if (session === "none") return undefined;
	if (session !== undefined) return session;
	if (!o.parentSaved) return undefined;
	const id = (o.model ?? "").split("/").pop()!;
	const slug = id.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+/, "").slice(0, 40).replace(/-+$/, "");
	const base = slug || "default";
	let name = base;
	for (let n = 2; o.busy?.(name); n++) name = `${base.slice(0, 40 - `-${n}`.length).replace(/-+$/, "")}-${n}`;
	return name;
}

export const sessionPath = (root: string, parentId: string, name: string) => path.join(root, parentId, `${name}.jsonl`);

// rpc mode: each call starts with [send 0]; subagent_ctl send adds [send N] messages to the same round.
const LATER_SEND = /^\[send [1-9]\d*\] /;
const firstText = (c: unknown): string =>
	typeof c === "string" ? c : Array.isArray(c) ? (c.find((p: any) => p?.type === "text")?.text ?? "") : "";

/** The start directory, the rounds (calls: user messages that are not a later send) and the context size of the last answer. */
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
		if (m?.role === "user" && !LATER_SEND.test(firstText(m.content))) info.rounds++;
		if (m?.role === "assistant" && m.usage) info.contextTokens = (m.usage.input ?? 0) + (m.usage.cacheRead ?? 0) + (m.usage.cacheWrite ?? 0);
	}
	return info;
}

/** Shown before the answer, so a lost context is visible (a new session after /fork or a wrong name). */
export function sessionMarker(name: string, s: SessionInfo): string {
	const marker = `[${name}: ${s.rounds <= 1 ? "new" : `round ${s.rounds}`} · ctx ${Math.round(s.contextTokens / 1000)}k]`;
	return s.contextTokens >= LARGE ? `${marker} Large context: for a new topic, use a new session name.` : marker;
}

const real = (p: string) => {
	try {
		return realpathSync(p);
	} catch {
		return p;
	}
};

/** The checks before a named child starts; an error means nothing runs. */
export function prepare(
	name: string,
	o: { parentId: string; parentFile: string | undefined; root: string; cwd: string; busy: (file: string) => string | undefined },
): { file: string } | { error: string } {
	const bad = checkName(name);
	if (bad) return { error: bad };
	if (!o.parentFile) return { error: "A named session needs a saved parent session (this one runs with --no-session)." };
	const file = sessionPath(o.root, o.parentId, name);
	const running = o.busy(file);
	if (running) return { error: `Session "${name}" is busy: ${running} still runs on it. Use subagent_ctl send to give it a message, or wait for its result and call again with this session.` };
	const first = readSession(file)?.cwd;
	// pi pins the start directory of a session; a different cwd would be ignored without a word.
	if (first && real(first) !== real(o.cwd)) return { error: `Session "${name}" started in ${first}, not ${o.cwd}. Use another name for another directory.` };
	return { file };
}

/** The marker for a finished round. */
export function markerFor(name: string, file: string): string {
	const s = readSession(file);
	return s ? sessionMarker(name, s) : `[${name}: no session file]`;
}
