import { describe, expect, it } from "vitest";
import { parsePrediction } from "../omp-lib/prediction.ts";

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
