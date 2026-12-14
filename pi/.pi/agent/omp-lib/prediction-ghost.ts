/**
 * OMP prediction ghost: dim text after the cursor in the input box.
 * Tab or Right inserts the rest of the prediction; it never sends.
 * A long guess wraps to new lines like typed text, up to MAX_GHOST_LINES.
 * pi-tui helpers are passed in (GhostDeps).
 */

/** Lines the ghost may use, the cursor line included. */
export const MAX_GHOST_LINES = 3;
const ELLIPSIS = "\u2026";
const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const graphemes = (s: string) => Array.from(segmenter.segment(s), (g) => g.segment);

export interface GhostDeps {
	renderFakeCursor(text: string): string;
	visibleWidth(text: string): number;
	matchesKey(data: string, key: "tab" | "right"): boolean;
	dim(text: string): string;
}

/** The editor methods the ghost uses (pi-tui Editor and its subclasses). */
export interface GhostEditor {
	getText(): string;
	getCursor(): { line: number; col: number };
	isShowingAutocomplete(): boolean;
	insertTextAtCursor(text: string): void;
	getPaddingX?(): number;
	render(width: number): string[];
	handleInput(data: string): void;
}

/** The part of the prediction not typed yet: only while the one-line text starts it and the cursor is at the end. */
export function ghostSuffix(text: string, cursor: { line: number; col: number }, prediction: string | undefined): string | undefined {
	if (!prediction || text.includes("\n") || cursor.line !== 0 || cursor.col !== text.length) return undefined;
	return text.length < prediction.length && prediction.startsWith(text) ? prediction.slice(text.length) : undefined;
}

/**
 * Greedy word wrap: the first line is `first` cells wide, the others `width`.
 * A word that does not fit goes to the next line; a word longer than a line is cut.
 * Over `maxLines`, the last line ends with an ellipsis.
 */
export function wrapGhost(text: string, first: number, width: number, maxLines: number, w: (s: string) => number): string[] {
	const lines = [""];
	const cap = () => (lines.length === 1 ? first : width);
	const fits = (s: string) => w(lines[lines.length - 1] + s) <= cap();
	for (const word of text.split(/(?<= )/)) {
		const bare = word.trimEnd();
		if (!fits(bare) && (lines[lines.length - 1] !== "" || w(bare) <= width)) lines.push("");
		for (const g of graphemes(word)) {
			if (fits(g)) lines[lines.length - 1] += g;
			else if (g !== " ") lines.push(g); // a space at a line end is dropped
		}
	}
	const out = lines.map((l) => l.trimEnd());
	if (out.length <= maxLines) return out;
	const last = graphemes(out[maxLines - 1]);
	const lastCap = maxLines === 1 ? first : width;
	while (last.length && w(last.join("") + ELLIPSIS) > lastCap) last.pop();
	return [...out.slice(0, maxLines - 1), last.join("") + ELLIPSIS];
}

/**
 * Paint the ghost on the editor lines: the cursor line gets the first part, and the
 * rest goes on new lines below it, inside the editor padding. Same geometry as
 * pi-tui Editor.render (padding clamp, 1 column for the cursor without padding).
 */
export function paintGhost(lines: string[], suffix: string, width: number, paddingX: number, d: GhostDeps): string[] {
	const blank = d.renderFakeCursor(" ");
	const row = lines.findIndex((l) => l.includes(blank));
	if (row < 0) return lines;
	const line = lines[row];
	const before = line.slice(0, line.indexOf(blank));
	const pad = Math.min(paddingX, Math.max(0, Math.floor((width - 1) / 2)));
	const layoutWidth = Math.max(1, width - pad * 2 - (pad ? 0 : 1));
	const room = Math.max(0, width - pad - d.visibleWidth(before) - 1);
	// Only a 1-cell grapheme fits the cursor cell (a wide one made the line too wide: Fable B1).
	const head = graphemes(suffix)[0];
	const inCursor = d.visibleWidth(head) === 1;
	const cursor = inCursor ? d.renderFakeCursor(head) : blank;
	const parts = wrapGhost(inCursor ? suffix.slice(head.length) : suffix, room, layoutWidth, MAX_GHOST_LINES, d.visibleWidth);
	const fill = (used: number) => " ".repeat(Math.max(0, width - used));
	const ghost = (s: string) => (s ? d.dim(s) : "");
	const cursorLine = before + cursor + ghost(parts[0]) + fill(d.visibleWidth(before) + 1 + d.visibleWidth(parts[0]));
	const more = parts.slice(1).map((p) => " ".repeat(pad) + ghost(p) + fill(pad + d.visibleWidth(p)));
	return [...lines.slice(0, row), cursorLine, ...more, ...lines.slice(row + 1)];
}

/** Patch the editor object in place (other extensions keep their editor class and its look). An editor without the needed methods stays as it is. */
export function withGhost<E extends GhostEditor>(editor: E, prediction: () => string | undefined, d: GhostDeps): E {
	const needs = ["getText", "getCursor", "isShowingAutocomplete", "insertTextAtCursor", "render", "handleInput"] as const;
	if (needs.some((m) => typeof editor[m] !== "function")) return editor; // not a pi-tui Editor: no ghost
	const render = editor.render.bind(editor);
	const handleInput = editor.handleInput.bind(editor);
	const suffix = () => ghostSuffix(editor.getText(), editor.getCursor(), prediction());
	editor.render = (width: number) => {
		const s = suffix();
		const lines = render(width);
		return s ? paintGhost(lines, s, width, editor.getPaddingX?.() ?? 0, d) : lines;
	};
	editor.handleInput = (data: string) => {
		const s = suffix();
		if (s && !editor.isShowingAutocomplete() && (d.matchesKey(data, "tab") || d.matchesKey(data, "right"))) {
			editor.insertTextAtCursor(s);
			return;
		}
		handleInput(data);
	};
	return editor;
}
