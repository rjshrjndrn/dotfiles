import { describe, expect, it } from "vitest";
import { extractNext, parsePrediction, shouldRequest } from "../omp-lib/prediction.ts";

/**
 * OMP prediction module (port of oh-my-pi "composer predictions").
 *
 * After a turn, the input box shows a guess of the user's next message as ghost
 * text; Tab or Right inserts it. Enter sends only typed text.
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
