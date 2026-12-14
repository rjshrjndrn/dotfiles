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

const isSpace = (g: string) => /\s/.test(g);
// Same as pi-tui cjkBreakRegex (utils.js): a line can break before or after these.
const CJK = /[\p{Script_Extensions=Han}\p{Script_Extensions=Hiragana}\p{Script_Extensions=Katakana}\p{Script_Extensions=Hangul}\p{Script_Extensions=Bopomofo}]/u;
/** pi-tui wordWrapLine: a break may follow a space before a word, or sit next to a CJK character. */
const canBreak = (g: string, next: string) => (isSpace(g) ? !isSpace(next) : !isSpace(next) && (CJK.test(g) || CJK.test(next)));

/**
 * Word wrap with the rules of pi-tui wordWrapLine, so the ghost does not move when Tab
 * inserts it (F38). The first line has `first` free cells, the others `width`; `prev` is
 * the character before the text on the first line. Over `maxLines`, the last line ends
 * with an ellipsis.
 */
export function wrapGhost(text: string, first: number, width: number, maxLines: number, w: (s: string) => number, prev = ""): string[] {
	const gs = graphemes(text);
	const lines: string[] = [];
	let cur = "";
	let curW = 0;
	let cap = first;
	let opp = prev && gs.length && canBreak(prev, gs[0]) ? 0 : -1; // index in cur
	let oppW = 0;
	for (let i = 0; i < gs.length; i++) {
		const g = gs[i];
		const gw = w(g);
		if (curW + gw > cap) {
			if (opp >= 0 && curW - oppW + gw <= width) {
				lines.push(cur.slice(0, opp));
				cur = cur.slice(opp);
				curW -= oppW;
			} else if (cur || lines.length === 0) {
				lines.push(cur); // on the first line, the typed text is before cur
				cur = "";
				curW = 0;
			}
			opp = -1;
			cap = width;
		}
		cur += g;
		curW += gw;
		if (i + 1 < gs.length && canBreak(g, gs[i + 1])) {
			opp = cur.length;
			oppW = curW;
		}
	}
	lines.push(cur);
	const out = lines.map((l) => l.trimEnd());
	if (out.length <= maxLines) return out;
	const last = graphemes(out[maxLines - 1]);
	const lastCap = maxLines === 1 ? first : width;
	while (last.length && w(last.join("") + ELLIPSIS) > lastCap) last.pop();
	return [...out.slice(0, maxLines - 1), last.join("") + ELLIPSIS];
}

const ANSI = /\x1b\[[0-9;]*m|\x1b_[^\x07]*\x07/g;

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
	const typed = d.visibleWidth(before) - pad; // text cells before the cursor on this line
	// The first grapheme goes under the cursor with its real width (a wide one counted as 1 made the line too wide: Fable B1).
	const head = graphemes(suffix)[0];
	const headW = d.visibleWidth(head);
	const inCursor = headW > 0 && typed + headW <= layoutWidth;
	const cursor = inCursor ? d.renderFakeCursor(head) : blank;
	const prev = inCursor ? head : (graphemes(before.replace(ANSI, "").slice(pad)).at(-1) ?? "");
	const rest = inCursor ? suffix.slice(head.length) : suffix;
	const parts = wrapGhost(rest, layoutWidth - typed - (inCursor ? headW : 0), layoutWidth, MAX_GHOST_LINES, d.visibleWidth, prev);
	const fill = (used: number) => " ".repeat(Math.max(0, width - used));
	const ghost = (s: string) => (s ? d.dim(s) : "");
	const cursorLine = before + cursor + ghost(parts[0]) + fill(d.visibleWidth(before) + (inCursor ? headW : 1) + d.visibleWidth(parts[0]));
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
