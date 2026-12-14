import { describe, expect, it } from "vitest";
import { buildRequest, lastReply, parsePrediction, REPLY_TAIL, shouldRequest } from "../omp-lib/prediction.ts";

/**
 * OMP prediction module (port of oh-my-pi "composer predictions").
 *
 * After a turn, a small model guesses the user's next message. The input box
 * shows it as ghost text; Tab or Right inserts it, Enter sends it.
 *
 * parsePrediction turns the model reply into the one line to show, or
 * undefined when there is nothing to show (rules from OMP parseComposerPrediction,
 * plus tag cleanup: haiku-4-5 echoed the prompt tags in the backtest).
 */
describe("parsePrediction", () => {
	it("keeps a plain reply", () => {
		expect(parsePrediction("go with O1")).toBe("go with O1");
	});

	it("trims and joins lines into one line", () => {
		expect(parsePrediction("  go with O1\n and commit  \n")).toBe("go with O1 and commit");
	});

	it("strips the composer-prediction tags", () => {
		expect(parsePrediction("<composer-prediction>\ngo\n</composer-prediction>")).toBe("go");
	});

	it.each([
		['"go with O1"', "go with O1"],
		["'go with O1'", "go with O1"],
		["`go with O1`", "go with O1"],
		["\u201cgo with O1\u201d", "go with O1"],
	])("strips wrapping quotes: %s", (reply, want) => {
		expect(parsePrediction(reply)).toBe(want);
	});

	it("keeps quotes inside the text", () => {
		expect(parsePrediction('rename it to "prediction"')).toBe('rename it to "prediction"');
	});

	it.each([
		["", "empty"],
		["   \n ", "only space"],
		["<composer-prediction>\n</composer-prediction>", "empty tags"],
		["NO_PREDICTION", "skip reply"],
		["<composer-prediction>NO_PREDICTION</composer-prediction>", "skip reply in tags"],
		['"NO_PREDICTION"', "quoted skip reply"],
		["x".repeat(501), "longer than 500 characters"],
	])("returns undefined for %j (%s)", (reply) => {
		expect(parsePrediction(reply)).toBeUndefined();
	});

	it("keeps a reply of exactly 500 characters", () => {
		expect(parsePrediction("x".repeat(500))).toBe("x".repeat(500));
	});
});

const user = (text: string) => ({ type: "message", message: { role: "user", content: [{ type: "text", text }] } });
const assistant = (stopReason: string, ...content: any[]) => ({ type: "message", message: { role: "assistant", stopReason, content } });
const txt = (text: string) => ({ type: "text", text });
const call = { type: "toolCall", id: "c1", name: "bash", arguments: {} };
const result = { type: "message", message: { role: "toolResult", content: [txt("ok")] } };

/** lastReply: the assistant text the user answers next; the only input of the request (O8). */
describe("lastReply", () => {
	it("returns the text of a finished reply", () => {
		expect(lastReply([user("hi"), assistant("stop", txt("Pick O1 or O2."))])).toBe("Pick O1 or O2.");
	});

	it("joins all assistant text since the last user message, also text before a tool call", () => {
		const entries = [user("old"), assistant("stop", txt("old reply")), user("new"), assistant("toolUse", txt("Options: O1, O2."), call), result, assistant("stop")];
		expect(lastReply(entries)).toBe("Options: O1, O2.");
	});

	it("skips entries that are not messages", () => {
		const entries = [user("hi"), assistant("stop", txt("done")), { type: "usage" }, { type: "session_info" }];
		expect(lastReply(entries)).toBe("done");
	});

	it(`keeps only the last ${2000} characters`, () => {
		const long = `${"a".repeat(3000)}END`;
		const got = lastReply([user("hi"), assistant("stop", txt(long))]);
		expect(REPLY_TAIL).toBe(2000);
		expect(got).toHaveLength(2000);
		expect(got?.endsWith("END")).toBe(true);
	});

	it.each([
		["no entries", []],
		["last message is the user's", [assistant("stop", txt("x")), user("hi")]],
		["stopped with Esc", [user("hi"), assistant("aborted", txt("partial"))]],
		["error", [user("hi"), assistant("error", txt("partial"))]],
		["still in tool use", [user("hi"), assistant("toolUse", txt("x"), call)]],
		["finished with no text", [user("hi"), assistant("stop")]],
	])("returns undefined: %s", (_label, entries) => {
		expect(lastReply(entries as any[])).toBeUndefined();
	});
});

describe("buildRequest", () => {
	it("sends the OMP prompt as system prompt and the reply as one user message", () => {
		const req = buildRequest("Pick O1 or O2.");
		expect(req.systemPrompt).toContain("Predict the user's next message");
		expect(req.systemPrompt).toContain("NO_PREDICTION");
		expect(req.messages).toHaveLength(1);
		expect(req.messages[0].role).toBe("user");
		expect(req.messages[0].content).toEqual([{ type: "text", text: expect.stringContaining("Pick O1 or O2.") }]);
	});
});

describe("shouldRequest", () => {
	const ok = { aborted: false, editorText: "", idle: true, hasPending: false };
	it("is true after a normal turn with an empty input box", () => {
		expect(shouldRequest(ok)).toBe(true);
	});
	it.each([
		["stopped with Esc", { aborted: true }],
		["text in the input box", { editorText: "go" }],
		["only a space in the input box", { editorText: " " }],
		["agent not idle", { idle: false }],
		["message queued", { hasPending: true }],
	])("is false: %s", (_label, change) => {
		expect(shouldRequest({ ...ok, ...change })).toBe(false);
	});
});
