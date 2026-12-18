import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { checkName, markerFor, prepare, readSession, resolveSession, sessionMarker, sessionPath } from "../subagent-lib/session.ts";

/**
 * A named subagent keeps its pi session across calls, scoped to the parent
 * session: ~/.pi/agent/subagent-sessions/<parentId>/<name>.jsonl.
 * The name becomes a path, so it is checked. The child session file tells the
 * start directory (pi pins it), the number of rounds, and the context size.
 */

describe("checkName", () => {
	it("accepts short lowercase names with dashes", () => {
		expect(checkName("review")).toBeUndefined();
		expect(checkName("todo-review-2")).toBeUndefined();
	});
	it("rejects anything that could leave the directory or is too long", () => {
		for (const bad of ["", "../x", "a/b", "Review", "-x", "a.jsonl", "a".repeat(41)]) expect(checkName(bad)).toMatch(/session name/);
	});
});

describe("sessionPath", () => {
	it("is <root>/<parentId>/<name>.jsonl", () => {
		expect(sessionPath("/root", "01a2708d", "review")).toBe("/root/01a2708d/review.jsonl");
	});
});

describe("readSession", () => {
	const dir = mkdtempSync(path.join(tmpdir(), "subsess-"));
	const file = (name: string, lines: object[]) => {
		const f = path.join(dir, name);
		writeFileSync(f, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
		return f;
	};
	const user = { type: "message", message: { role: "user", content: "x" } };
	const assistant = (input: number, cacheRead: number, cacheWrite: number) => ({
		type: "message",
		message: { role: "assistant", usage: { input, cacheRead, cacheWrite, output: 5 } },
	});

	it("no file: nothing", () => {
		expect(readSession(path.join(dir, "missing.jsonl"))).toBeUndefined();
	});

	it("gives the start directory, the rounds (user messages) and the last context size", () => {
		const f = file("a.jsonl", [
			{ type: "session", cwd: "/work/a" },
			{ type: "model_change" },
			user,
			assistant(10, 1000, 200),
			{ type: "message", message: { role: "toolResult" } },
			user,
			assistant(13, 8843, 152),
		]);
		expect(readSession(f)).toEqual({ cwd: "/work/a", rounds: 2, contextTokens: 9008 });
	});

	it("rpc mode: a [send N] message with N >= 1 is not a new round (live: 1 call + 1 send showed round 2)", () => {
		const say = (text: string) => ({ type: "message", message: { role: "user", content: [{ type: "text", text }] } });
		const f = file("sends.jsonl", [
			{ type: "session", cwd: "/w" },
			say("Task: an old json-mode round"),
			say("[send 0] run the review"),
			say("[send 1] also check X"),
			say("[send 12] and Y"),
			say("[send 0] next round"),
		]);
		expect(readSession(f)?.rounds).toBe(3);
	});

	it("a cut last line (child killed while writing) is skipped", () => {
		const f = path.join(dir, "cut.jsonl");
		writeFileSync(f, `${JSON.stringify({ type: "session", cwd: "/w" })}\n${JSON.stringify(user)}\n{"type":"mess`);
		expect(readSession(f)).toEqual({ cwd: "/w", rounds: 1, contextTokens: 0 });
	});
});

describe("sessionMarker", () => {
	it("first round is new; later rounds count", () => {
		expect(sessionMarker("review", { cwd: "/w", rounds: 1, contextTokens: 12_400 })).toBe("[review: new · ctx 12k]");
		expect(sessionMarker("review", { cwd: "/w", rounds: 3, contextTokens: 99_999 })).toBe("[review: round 3 · ctx 100k]");
	});
	it("above 100k tokens it tells the model to use a new name for a new topic", () => {
		expect(sessionMarker("review", { cwd: "/w", rounds: 4, contextTokens: 183_000 })).toBe(
			"[review: round 4 · ctx 183k] Large context: for a new topic, use a new session name.",
		);
	});
});

/** The checks before a named child starts. Each failure is an error result, nothing runs. */
describe("prepare", () => {
	const root = mkdtempSync(path.join(tmpdir(), "subroot-"));
	const work = mkdtempSync(path.join(tmpdir(), "subwork-")); // macOS: /var/… is a link to /private/var/…
	const base = { parentId: "p1", parentFile: "/sessions/p1.jsonl", root, cwd: work, busy: () => undefined };

	it("a valid first call gives the file under root/parentId", () => {
		expect(prepare("review", base)).toEqual({ file: path.join(root, "p1", "review.jsonl") });
	});
	it("a bad name is an error", () => {
		expect(prepare("../x", base)).toEqual({ error: expect.stringMatching(/session name/) });
	});
	it("a parent without a session file is an error", () => {
		expect(prepare("review", { ...base, parentFile: undefined })).toEqual({ error: expect.stringMatching(/saved parent session/) });
	});
	it("a running child on the same file is an error that names it", () => {
		expect(prepare("review", { ...base, busy: () => "sub-3-x-y" })).toEqual({ error: expect.stringMatching(/sub-3-x-y/) });
		// rpc mode: a running child takes messages, so "another name" would lose its context.
		const busy = prepare("review", { ...base, busy: () => "sub-3-x-y" }) as { error: string };
		expect(busy.error).toMatch(/subagent_ctl send/);
		expect(busy.error).not.toMatch(/another name/);
	});
	it("a later call from another directory is an error; the same directory by its real path is not", () => {
		mkdirSync(path.join(root, "p1"), { recursive: true });
		writeFileSync(path.join(root, "p1", "review.jsonl"), JSON.stringify({ type: "session", cwd: realpathSync(work) }) + "\n");
		expect(prepare("review", base)).toEqual({ file: path.join(root, "p1", "review.jsonl") });
		expect(prepare("review", { ...base, cwd: tmpdir() })).toEqual({ error: expect.stringMatching(/started in/) });
	});
});

/**
 * Every child keeps a session by default, so a later review round does not
 * send the same data again. With no name, the name comes from the model:
 * "review with fable" twice in one parent session resumes one child.
 * "none" asks for a throwaway child. A parent with no session file (pi
 * --no-session) cannot own a child session, so a default name falls back
 * to a throwaway child; an explicit name stays an error in prepare.
 */
describe("resolveSession", () => {
	const saved = { model: "anthropic/claude-fable-5-2", parentSaved: true };

	it("an explicit name is kept", () => {
		expect(resolveSession("todo-review", saved)).toBe("todo-review");
	});
	it("an explicit name is kept also when the parent is not saved (prepare gives the error)", () => {
		expect(resolveSession("todo-review", { ...saved, parentSaved: false })).toBe("todo-review");
	});
	it("no name: the name is the model id without the provider", () => {
		expect(resolveSession(undefined, saved)).toBe("claude-fable-5-2");
	});
	it("no name: the model id becomes a valid name (lowercase, a-z0-9 and -, max 40)", () => {
		const name = resolveSession(undefined, { ...saved, model: "openrouter/Qwen/Qwen3.5_Coder:Free" });
		expect(name).toBe("qwen3-5-coder-free");
		expect(checkName(name!)).toBeUndefined();
		const long = resolveSession(undefined, { ...saved, model: `x/${"a".repeat(60)}` });
		expect(long).toHaveLength(40);
		expect(checkName(long!)).toBeUndefined();
	});
	it("no name and no model: the name is 'default'", () => {
		expect(resolveSession(undefined, { ...saved, model: undefined })).toBe("default");
		expect(resolveSession(undefined, { ...saved, model: "x/:::" })).toBe("default");
	});
	it("no name and the parent is not saved: a throwaway child", () => {
		expect(resolveSession(undefined, { ...saved, parentSaved: false })).toBeUndefined();
	});
	it("'none' asks for a throwaway child", () => {
		expect(resolveSession("none", saved)).toBeUndefined();
	});

	/** Two reviews at one time with one model: the second goes to the next free session, it does not fail. */
	const busyOn = (...names: string[]) => (n: string) => names.includes(n);
	it("no name and the default is busy: the first free -N suffix", () => {
		expect(resolveSession(undefined, { ...saved, busy: busyOn("claude-fable-5-2") })).toBe("claude-fable-5-2-2");
		expect(resolveSession(undefined, { ...saved, busy: busyOn("claude-fable-5-2", "claude-fable-5-2-2") })).toBe("claude-fable-5-2-3");
	});
	it("no name and the default is free: the default, also when a -N one is busy", () => {
		expect(resolveSession(undefined, { ...saved, busy: busyOn("claude-fable-5-2-2") })).toBe("claude-fable-5-2");
	});
	it("a suffix on a 40-character default cuts the base, so the name stays valid", () => {
		const base = "a".repeat(40);
		const name = resolveSession(undefined, { ...saved, model: `x/${base}`, busy: busyOn(base) })!;
		expect(name).toBe(`${"a".repeat(38)}-2`);
		expect(checkName(name)).toBeUndefined();
	});
	it("an explicit busy name is kept (prepare gives the busy error)", () => {
		expect(resolveSession("todo-review", { ...saved, busy: busyOn("todo-review") })).toBe("todo-review");
	});
});

describe("markerFor", () => {
	it("a child that wrote no session file says so", () => {
		expect(markerFor("review", "/nope/review.jsonl")).toBe("[review: no session file]");
	});
});
