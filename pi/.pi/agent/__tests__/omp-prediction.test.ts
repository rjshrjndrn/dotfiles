import { afterEach, describe, expect, it, vi } from "vitest";
import { buildRequest, extractNext, lastReply, parsePrediction, PredictionController, REPLY_TAIL, shouldRequest } from "../omp-lib/prediction.ts";

/**
 * OMP prediction module (port of oh-my-pi "composer predictions").
 *
 * After a turn, a small model guesses the user's next message. The input box
 * shows it as ghost text; Tab or Right inserts it. Enter sends only typed text.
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

	// Fable B2: the outer pair is not one quote when the inner text has the same quote.
	it.each([
		['"yes" or "no"', '"yes" or "no"'],
		["`a` and `b`", "`a` and `b`"],
		['"go\'', '"go\''],
	])("keeps quotes that are not one wrapping pair: %s", (reply, want) => {
		expect(parsePrediction(reply)).toBe(want);
	});

	// Fable R9: control characters would go to the terminal and into the input box.
	it.each([
		["go \x1b[31mred", "go [31mred"],
		["go\tnow", "go now"],
		["go\x07\x9bnow", "go now"],
		["\x1b", undefined],
	])("removes control characters: %j", (reply, want) => {
		expect(parsePrediction(reply)).toBe(want);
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
		expect(req.messages).toHaveLength(1);
		expect(req.messages[0].role).toBe("user");
		expect(req.messages[0].content).toEqual([{ type: "text", text: expect.stringContaining("Pick O1 or O2.") }]);
	});

	// F35: with a skip rule, haiku skipped 101 of 200 backtest turns; without it, 0 (and more hits).
	it("always asks for a guess: no skip rule, yes to a yes/no question, accept the recommended option", () => {
		const { systemPrompt } = buildRequest("x");
		expect(systemPrompt).not.toContain("NO_PREDICTION");
		expect(systemPrompt).toContain("Always give your best guess.");
		expect(systemPrompt).toContain("If the reply asks a yes/no question, answer yes.");
		expect(systemPrompt).toContain("If it recommends an option, accept it.");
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

/** A predictor the test resolves by hand; records each request and its abort signal. */
function fakePredictor() {
	const calls: { request: any; signal: AbortSignal; resolve: (s: string) => void; reject: (e: unknown) => void }[] = [];
	const predict = (request: any, signal: AbortSignal) =>
		new Promise<string>((resolve, reject) => calls.push({ request, signal, resolve, reject }));
	return { calls, predict };
}
const flush = () => new Promise((r) => setTimeout(r, 0));

describe("PredictionController", () => {
	afterEach(() => vi.useRealTimers());

	it("shows the parsed reply and calls onChange", async () => {
		const p = fakePredictor();
		const onChange = vi.fn();
		const c = new PredictionController({ timeoutMs: 1000, onChange });
		c.request("Pick O1 or O2.", p.predict);
		expect(p.calls).toHaveLength(1);
		expect(p.calls[0].request.messages[0].content[0].text).toContain("Pick O1 or O2.");
		p.calls[0].resolve('"go with O1"');
		await flush();
		expect(c.text()).toBe("go with O1");
		expect(onChange).toHaveBeenCalledTimes(1);
	});

	it("shows nothing for a skip reply", async () => {
		const p = fakePredictor();
		const c = new PredictionController({ timeoutMs: 1000 });
		c.request("done", p.predict);
		p.calls[0].resolve("NO_PREDICTION");
		await flush();
		expect(c.text()).toBeUndefined();
	});

	it("a new request aborts the old one; the old reply is dropped", async () => {
		const p = fakePredictor();
		const c = new PredictionController({ timeoutMs: 1000 });
		c.request("a", p.predict);
		c.request("b", p.predict);
		expect(p.calls[0].signal.aborted).toBe(true);
		p.calls[0].resolve("old");
		p.calls[1].resolve("new");
		await flush();
		expect(c.text()).toBe("new");
	});

	it("cancel aborts, clears the shown text, and drops a late reply", async () => {
		const p = fakePredictor();
		const onChange = vi.fn();
		const c = new PredictionController({ timeoutMs: 1000, onChange });
		c.request("a", p.predict);
		p.calls[0].resolve("go");
		await flush();
		c.request("b", p.predict);
		c.cancel();
		expect(p.calls[1].signal.aborted).toBe(true);
		expect(c.text()).toBeUndefined();
		p.calls[1].resolve("late");
		await flush();
		expect(c.text()).toBeUndefined();
		expect(onChange).toHaveBeenCalledTimes(2); // shown, then cleared
	});

	it("a timeout aborts the request and shows nothing", async () => {
		vi.useFakeTimers();
		const p = fakePredictor();
		const c = new PredictionController({ timeoutMs: 1000 });
		c.request("a", p.predict);
		vi.advanceTimersByTime(1000);
		expect(p.calls[0].signal.aborted).toBe(true);
		p.calls[0].resolve("too late");
		await vi.runAllTimersAsync();
		expect(c.text()).toBeUndefined();
	});

	it("a predictor error shows nothing and does not throw", async () => {
		const p = fakePredictor();
		const c = new PredictionController({ timeoutMs: 1000 });
		c.request("a", p.predict);
		p.calls[0].reject(new Error("rate limit"));
		await flush();
		expect(c.text()).toBeUndefined();
	});
});

/**
 * extractNext reads the <next>…</next> line that the main agent adds at the end of
 * its final reply (O17). It returns the reply without the tag (for the history, so
 * the next request keeps the same prefix) and the one line the ghost shows.
 */
describe("extractNext", () => {
	it("takes the tag at the end and removes it with the space before it", () => {
		expect(extractNext("Recommended: O1.\n\n<next>go with O1</next>")).toEqual({ clean: "Recommended: O1.", next: "go with O1" });
	});

	it("keeps a text without a tag exactly as it is", () => {
		const text = "No tag here.\n";
		expect(extractNext(text)).toEqual({ clean: text, next: undefined });
	});

	it("removes an empty tag and shows nothing", () => {
		expect(extractNext("Done.\n<next></next>")).toEqual({ clean: "Done.", next: undefined });
	});

	it("removes a tag in the middle of the text", () => {
		expect(extractNext("Pick O1 <next>O1</next> or O2.")).toEqual({ clean: "Pick O1 or O2.", next: "O1" });
	});

	it("removes all tags and the last one wins", () => {
		expect(extractNext("a <next>first</next>\nb\n<next>second</next>")).toEqual({ clean: "a\nb", next: "second" });
	});

	it("cleans the tag text like a model reply", () => {
		expect(extractNext('Ok.\n<next>\n  "go with\n O1"  \n</next>')).toEqual({ clean: "Ok.", next: "go with O1" });
	});

	it("leaves an unclosed tag in the text", () => {
		const text = "Use <next> carefully.";
		expect(extractNext(text)).toEqual({ clean: text, next: undefined });
	});
});
