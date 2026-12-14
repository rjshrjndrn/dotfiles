import { describe, expect, it, vi } from "vitest";
import { readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { ghostSuffix, withGhost, wrapGhost } from "../omp-lib/prediction-ghost.ts";

/**
 * OMP prediction ghost: the prediction shows as dim text in the input box.
 * Tab or Right inserts the rest; it never sends. A long guess wraps to new lines.
 * Render tests use the real pi-tui Editor; key tests use a fake editor.
 */
const deps = {
	renderFakeCursor: (t: string) => `[${t}]`,
	visibleWidth: (s: string) => s.length,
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

describe("wrapGhost", () => {
	const w = (t: string) => t.length;
	it("fills the first line, then wraps at word ends", () => {
		expect(wrapGhost("ith the fix and run tests", 8, 10, 3, w)).toEqual(["ith the", "fix and", "run tests"]);
	});
	it("moves a word that does not fit the first line to the next line, after a typed space", () => {
		expect(wrapGhost("commit now", 3, 10, 3, w, " ")).toEqual(["", "commit now"]);
	});
	it("cuts a word that is joined to the typed text, like pi-tui does", () => {
		expect(wrapGhost("commit now", 3, 10, 3, w)).toEqual(["com", "mit now"]);
	});
	// F38: pi-tui moves a word down when the space after it does not fit.
	it("moves a word down when the space after it does not fit", () => {
		expect(wrapGhost("ab cd ef", 5, 5, 3, w)).toEqual(["ab", "cd ef"]);
	});
	it("cuts a word that is longer than a line", () => {
		expect(wrapGhost("abcdefghijkl", 4, 5, 4, w)).toEqual(["abcd", "efghi", "jkl"]);
	});
	it(`stops at the line limit and ends with an ellipsis`, () => {
		expect(wrapGhost("aa bb cc dd ee ff", 5, 5, 2, w)).toEqual(["aa", "bb\u2026"]);
	});
	it("keeps the text when it fits", () => {
		expect(wrapGhost("go", 10, 10, 3, w)).toEqual(["go"]);
	});
});

// Real pi-tui (the plain-text fakes hid the wide-character crash, Fable B1).
const MISE = join(homedir(), ".local/share/mise/installs/npm-earendil-works-pi-coding-agent/latest/node_modules/.mise");
const tuiDir = readdirSync(MISE).find((n) => n.startsWith("@earendil-works+pi-tui@"))!;
const tui = await import(join(MISE, tuiDir, "node_modules/@earendil-works/pi-tui/dist/index.js"));
const real = { renderFakeCursor: tui.renderFakeCursor, visibleWidth: tui.visibleWidth, matchesKey: tui.matchesKey, dim: (s: string) => `\x1b[2m${s}\x1b[22m` };
const plain = (s: string) => s.replace(/\x1b_[^\x07]*\x07/g, "").replace(/\x1b\[[0-9;]*m/g, "");
function realEditor(text: string, prediction: string, paddingX = 0) {
	const e = new tui.Editor({ terminal: { rows: 40 }, requestRender() {} }, { borderColor: (s: string) => s, selectList: {} }, { paddingX });
	e.setText(text);
	return withGhost(e, () => prediction, real);
}
/** Lines between the top and the bottom border. */
const content = (lines: string[]) => lines.slice(1, lines.findLastIndex((l: string) => /^─+$/.test(plain(l)))).map(plain);

describe("ghost on the real editor", () => {
	const cases = ["go with O1", "Yes, run the registry check now, read-only, and report back which EE tags exist before we pick an option.", "\u{1F44D} go ahead", "\u597D\u7684\uFF0C\u63D0\u4EA4\u5427", "a\u597D\u7684b".repeat(20)];
	for (const width of [12, 20, 40]) {
		for (const paddingX of [0, 1]) {
			for (const typed of ["", "g"]) {
				it.each(cases)(`no line is wider than the box (width ${width}, padding ${paddingX}, typed ${JSON.stringify(typed)}): %j`, (prediction) => {
					const text = prediction.startsWith(typed) ? typed : "";
					for (const line of realEditor(text, prediction, paddingX).render(width)) expect(real.visibleWidth(line)).toBeLessThanOrEqual(width);
				});
			}
		}
	}

	it("wraps a long guess to new lines like typed text, up to 3 lines", () => {
		const guess = "Yes, run the registry check now, read-only, and report back which EE tags exist before we pick an option.";
		const lines = content(realEditor("", guess).render(40)); // 105 chars, 3 x 39 cells
		expect(lines).toHaveLength(3);
		expect(lines.join(" ").replace(/ +/g, " ").trim()).toBe(guess);
	});

	it("cuts a guess longer than 3 lines with an ellipsis", () => {
		const guess = "Yes, run the registry check now, read-only, and report back which EE tags exist before we pick an option.";
		const lines = content(realEditor("", guess).render(30)); // 3 x 29 cells < 105
		expect(lines).toHaveLength(3);
		expect(lines[2].trimEnd().endsWith("\u2026")).toBe(true);
		expect(guess.startsWith(lines.join(" ").replace(/ +/g, " ").trim().slice(0, -1))).toBe(true);
	});

	// F38: the ghost must not jump when Tab inserts it.
	const sameCases = ["yes, go ahead and start the check", "go with O1", "ab cd ef gh ij kl mn", "\u597D\u7684\uFF0C\u63D0\u4EA4\u5427\u597D\u7684\uFF0C\u63D0\u4EA4\u5427", "Yes, run the registry check now and report back.", "\u{1F44D} go ahead with the plan", "abcdefghij\u597D\u7684", "abcdefghij klm"];
	for (const width of [12, 20, 24, 40]) {
		for (const paddingX of [0, 1]) {
			for (const typed of ["", "y", "g", "abcdefghij"]) {
				it.each(sameCases.filter((c) => c.startsWith(typed)))(`ghost lines match the inserted text (width ${width}, padding ${paddingX}, typed ${JSON.stringify(typed)}): %j`, (guess) => {
					const after = new tui.Editor({ terminal: { rows: 40 }, requestRender() {} }, { borderColor: (s: string) => s, selectList: {} }, { paddingX });
					after.setText(guess);
					const want = content(after.render(width)).map((l: string) => l.trimEnd());
					if (want.length > 3) return; // longer guesses are cut with an ellipsis
					expect(content(realEditor(typed, guess, paddingX).render(width)).map((l: string) => l.trimEnd())).toEqual(want);
				});
			}
		}
	}

	it("shows a short guess on the cursor line only", () => {
		const lines = content(realEditor("go w", "go with O1").render(40));
		expect(lines).toHaveLength(1);
		expect(lines[0].trimEnd()).toBe("go with O1");
	});

	it("keeps the continuation lines inside the padding", () => {
		const lines = content(realEditor("", "aaaa bbbb cccc dddd", 1).render(12));
		expect(lines.length).toBeGreaterThan(1);
		for (const l of lines) expect(l.startsWith(" ")).toBe(true);
	});

	// Fable B1 + F40: a wide first character goes under the cursor with its 2 cells counted.
	it("a wide first character sits under the cursor when it fits", () => {
		const [line] = realEditor("", "\u{1F44D} go", 0).render(20).slice(1, 2);
		expect(line).toContain(tui.renderFakeCursor("\u{1F44D}"));
		expect(line).toContain(real.dim(" go"));
		expect(real.visibleWidth(line)).toBe(20);
	});

	it("a wide first character that does not fit the line goes to the next line", () => {
		const lines = realEditor("abcdefghij", "abcdefghij\u597D\u7684", 0).render(12);
		expect(lines[1]).toContain(tui.renderFakeCursor(" "));
		expect(content(lines).map((l: string) => l.trimEnd())).toEqual(["abcdefghij", "\u597D\u7684"]);
	});

	it("renders as before with no prediction", () => {
		const e = new tui.Editor({ terminal: { rows: 40 }, requestRender() {} }, { borderColor: (s: string) => s, selectList: {} });
		e.setText("go");
		const before = e.render(20);
		expect(withGhost(e, () => undefined, real).render(20)).toEqual(before);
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
	// Fable R12: pi's EditorComponent does not require these methods; a minimal editor would throw on each render.
	it.each(["getCursor", "isShowingAutocomplete", "insertTextAtCursor"])("leaves an editor without %s unpatched", (method) => {
		const raw: any = fakeEditor();
		delete raw[method];
		const { render, handleInput } = raw;
		const e = withGhost(raw, () => "go", deps);
		expect(e).toBe(raw);
		expect(e.render).toBe(render);
		expect(e.handleInput).toBe(handleInput);
	});

	it("returns the same editor object (other extensions keep their editor)", () => {
		const e = fakeEditor();
		expect(withGhost(e as any, () => "go", deps)).toBe(e);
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
		const spy = vi.fn();
		raw.insertTextAtCursor = spy;
		e.handleInput("\t");
		expect(spy).not.toHaveBeenCalled();
	});
});
