import { describe, expect, it, vi } from "vitest";
import { ghostSuffix, paintGhost, withGhost } from "../omp-lib/prediction-ghost.ts";

/**
 * OMP prediction ghost: the prediction shows as dim text in the input box.
 * Tab or Right inserts the rest; it never sends. pi-tui helpers are passed in,
 * so the tests use plain-text fakes: the fake cursor is [x], dim text is <x>.
 */
const deps = {
	renderFakeCursor: (t: string) => `[${t}]`,
	visibleWidth: (s: string) => s.length,
	truncateToWidth: (s: string, w: number) => s.slice(0, w),
	matchesKey: (data: string, key: string) => (key === "tab" && data === "\t") || (key === "right" && data === "\x1b[C"),
	dim: (s: string) => `<${s}>`,
};

describe("ghostSuffix", () => {
	const end = (text: string) => ({ line: 0, col: text.length });
	it("shows the full prediction in an empty box", () => {
		expect(ghostSuffix("", end(""), "go with O1")).toBe("go with O1");
	});
	it("shows the rest while the typed text starts the prediction", () => {
		expect(ghostSuffix("go w", end("go w"), "go with O1")).toBe("ith O1");
	});
	it.each([
		["no prediction", "", end(""), undefined],
		["typed text differs", "go x", end("go x"), "go with O1"],
		["typed text is the full prediction", "go with O1", end("go with O1"), "go with O1"],
		["more than one line", "go\nw", { line: 1, col: 1 }, "go\nwith"],
		["cursor not at the end", "go w", { line: 0, col: 2 }, "go with O1"],
	])("shows nothing: %s", (_label, text, cursor, prediction) => {
		expect(ghostSuffix(text, cursor, prediction)).toBeUndefined();
	});
});

describe("paintGhost", () => {
	const lines = ["-----------", "go w[ ]      ", "-----------"];
	it("puts the first character under the cursor and the rest dim in the free space", () => {
		expect(paintGhost(lines, "ith O1", deps)).toEqual(["-----------", "go w[i]<th O1> ", "-----------"]);
	});
	it("cuts the ghost to the free space", () => {
		expect(paintGhost(["go w[ ]   "], "ith O1", deps)).toEqual(["go w[i]<th >"]);
	});
	it("leaves the lines alone when no line has a cursor at the end", () => {
		const noCursor = ["-----", "go w ", "-----"];
		expect(paintGhost(noCursor, "ith", deps)).toEqual(noCursor);
	});
});

function fakeEditor(text = "", autocomplete = false) {
	const e = {
		text,
		inserted: [] as string[],
		passed: [] as string[],
		getText: () => e.text,
		getCursor: () => ({ line: 0, col: e.text.length }),
		isShowingAutocomplete: () => autocomplete,
		insertTextAtCursor: (t: string) => {
			e.inserted.push(t);
			e.text += t;
		},
		render: (_w: number) => [`${e.text}[ ]   `],
		handleInput: (d: string) => {
			e.passed.push(d);
		},
	};
	return e;
}

describe("withGhost", () => {
	it("returns the same editor object (other extensions keep their editor)", () => {
		const e = fakeEditor();
		expect(withGhost(e as any, () => "go", deps)).toBe(e);
	});

	it("paints the ghost when there is a prediction", () => {
		const e = withGhost(fakeEditor() as any, () => "go", deps);
		expect(e.render(10)).toEqual(["[g]<o>  "]);
	});

	it("renders as before when there is no prediction", () => {
		const e = withGhost(fakeEditor() as any, () => undefined, deps);
		expect(e.render(10)).toEqual(["[ ]   "]);
	});

	it.each([
		["Tab", "\t"],
		["Right", "\x1b[C"],
	])("%s inserts the rest of the prediction and does not pass the key on", (_label, key) => {
		const raw = fakeEditor("go w");
		const e = withGhost(raw as any, () => "go with O1", deps);
		e.handleInput(key);
		expect(raw.inserted).toEqual(["ith O1"]);
		expect(raw.passed).toEqual([]);
	});

	it.each([
		["no prediction", () => undefined, false, "\t"],
		["autocomplete menu open", () => "go", true, "\t"],
		["Enter never sends the ghost", () => "go", false, "\r"],
		["other keys", () => "go", false, "x"],
	])("passes the key on: %s", (_label, prediction, autocomplete, key) => {
		const raw = fakeEditor("", autocomplete as boolean);
		const e = withGhost(raw as any, prediction as () => string | undefined, deps);
		e.handleInput(key);
		expect(raw.inserted).toEqual([]);
		expect(raw.passed).toEqual([key]);
	});

	it("a typed text that leaves the prediction hides the ghost", () => {
		const raw = fakeEditor("go x");
		const e = withGhost(raw as any, () => "go with O1", deps);
		expect(e.render(10)).toEqual(["go x[ ]   "]);
		const spy = vi.fn();
		raw.insertTextAtCursor = spy;
		e.handleInput("\t");
		expect(spy).not.toHaveBeenCalled();
	});
});
