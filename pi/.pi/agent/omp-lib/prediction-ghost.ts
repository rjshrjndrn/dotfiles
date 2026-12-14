/**
 * OMP prediction ghost: dim text after the cursor in the input box.
 * Tab or Right inserts the rest of the prediction; it never sends.
 * pi-tui helpers are passed in (GhostDeps), so the tests need no terminal.
 */

export interface GhostDeps {
	renderFakeCursor(text: string): string;
	visibleWidth(text: string): number;
	truncateToWidth(text: string, width: number): string;
	matchesKey(data: string, key: "tab" | "right"): boolean;
	dim(text: string): string;
}

/** The editor methods the ghost uses (pi-tui Editor and its subclasses). */
export interface GhostEditor {
	getText(): string;
	getCursor(): { line: number; col: number };
	isShowingAutocomplete(): boolean;
	insertTextAtCursor(text: string): void;
	render(width: number): string[];
	handleInput(data: string): void;
}

/** The part of the prediction not typed yet: only while the one-line text starts it and the cursor is at the end. */
export function ghostSuffix(text: string, cursor: { line: number; col: number }, prediction: string | undefined): string | undefined {
	if (!prediction || text.includes("\n") || cursor.line !== 0 || cursor.col !== text.length) return undefined;
	return text.length < prediction.length && prediction.startsWith(text) ? prediction.slice(text.length) : undefined;
}

/** Draw the first ghost character under the fake cursor and the rest dim in the free space after it. */
export function paintGhost(lines: string[], suffix: string, d: GhostDeps): string[] {
	const blank = d.renderFakeCursor(" ");
	const row = lines.findIndex((l) => l.includes(blank));
	if (row < 0) return lines;
	const line = lines[row];
	const at = line.indexOf(blank);
	const after = line.slice(at + blank.length);
	const room = /^ */.exec(after)![0].length;
	const [first, ...restChars] = [...suffix];
	const rest = d.truncateToWidth(restChars.join(""), room);
	const painted = line.slice(0, at) + d.renderFakeCursor(first) + (rest ? d.dim(rest) : "") + " ".repeat(room - d.visibleWidth(rest)) + after.slice(room);
	return lines.map((l, i) => (i === row ? painted : l));
}

/** Patch the editor object in place (other extensions keep their editor class and its look). */
export function withGhost<E extends GhostEditor>(editor: E, prediction: () => string | undefined, d: GhostDeps): E {
	const render = editor.render.bind(editor);
	const handleInput = editor.handleInput.bind(editor);
	const suffix = () => ghostSuffix(editor.getText(), editor.getCursor(), prediction());
	editor.render = (width: number) => {
		const s = suffix();
		const lines = render(width);
		return s ? paintGhost(lines, s, d) : lines;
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
