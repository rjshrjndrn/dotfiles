import { describe, expect, it, vi } from "vitest";
import { ENTRY_TYPE, withCollapsedLspEntry } from "../omp-lib/lsp-collapse.ts";

/**
 * pi-lsp adds an "[lsp] edit diagnostics" entry after each edit batch. Collapsed, it showed
 * the heading plus 10 detail lines in a box with a background. Spec: collapsed shows only the
 * heading as one plain line (no box, no background) with the expand hint; expanded shows
 * pi-lsp's full view. Other pi calls do not change.
 */

/** pi-tui shapes: a Box with children; the heading is a Text with a private text field. */
class FakeText {
	constructor(private text: string) {}
	setText(t: string) { this.text = t; }
	get value() { return this.text; }
}
const fakeBox = () => ({ children: [new FakeText("[lsp] edit diagnostics · 1 error · 1 file"), "spacer", "preview"] });

function fakePi() {
	const renderers = new Map<string, (...a: any[]) => any>();
	const pi = {
		calls: [] as string[],
		registerEntryRenderer(type: string, r: (...a: any[]) => any) { renderers.set(type, r); },
		appendEntry(type: string) { this.calls.push(`append:${type}`); },
	};
	return { pi, renderers };
}

function setup(render = vi.fn((_d: unknown, _o: unknown, _t: unknown) => fakeBox() as any)) {
	const { pi, renderers } = fakePi();
	const expandOnClick = vi.fn((r: (...a: any[]) => any) => r);
	const line = (text: string) => ({ line: text });
	const wrapped = withCollapsedLspEntry(pi as any, { render, expandOnClick, hint: () => " (ctrl+o to expand)", line });
	return { pi, wrapped, renderers, render, expandOnClick };
}
const entry = { data: { cwd: "/r", outcomes: [] } };

describe("withCollapsedLspEntry", () => {
	it("collapsed: one plain line with the expand hint, not the box", () => {
		const { wrapped, renderers } = setup();
		wrapped.registerEntryRenderer(ENTRY_TYPE, () => "pi-lsp renderer");
		const out = renderers.get(ENTRY_TYPE)!(entry, { expanded: false }, {});
		expect(out).toEqual({ line: "[lsp] edit diagnostics · 1 error · 1 file (ctrl+o to expand)" });
	});

	it("expanded: pi-lsp's full view, no hint", () => {
		const { wrapped, renderers, render } = setup();
		wrapped.registerEntryRenderer(ENTRY_TYPE, () => "pi-lsp renderer");
		const opts = { expanded: true };
		const box = renderers.get(ENTRY_TYPE)!(entry, opts, "theme");
		expect(box.children.slice(1)).toEqual(["spacer", "preview"]);
		expect(box.children[0].value).toBe("[lsp] edit diagnostics · 1 error · 1 file");
		expect(render).toHaveBeenCalledWith(entry.data, opts, "theme");
	});

	it("click toggle: our renderer goes through expandOnClick", () => {
		const { wrapped, expandOnClick, renderers } = setup();
		wrapped.registerEntryRenderer(ENTRY_TYPE, () => "pi-lsp renderer");
		expect(expandOnClick).toHaveBeenCalledOnce();
		expect(renderers.get(ENTRY_TYPE)).toBe(expandOnClick.mock.results[0].value);
	});

	it("no entry when render gives nothing (invalid data)", () => {
		const { wrapped, renderers } = setup(vi.fn(() => undefined));
		wrapped.registerEntryRenderer(ENTRY_TYPE, () => "pi-lsp renderer");
		expect(renderers.get(ENTRY_TYPE)!({ data: {} }, { expanded: false }, {})).toBeUndefined();
	});

	it("heading without a text field: the heading itself, no box, no hint", () => {
		const heading = { render: () => ["h"] };
		const { wrapped, renderers } = setup(vi.fn(() => ({ children: [heading, "spacer"] })));
		wrapped.registerEntryRenderer(ENTRY_TYPE, () => "pi-lsp renderer");
		expect(renderers.get(ENTRY_TYPE)!(entry, { expanded: false }, {})).toBe(heading);
	});

	it("other entry types pass through unchanged", () => {
		const { wrapped, renderers, expandOnClick } = setup();
		const other = () => "x";
		wrapped.registerEntryRenderer("pi-lsp-enablement", other);
		expect(renderers.get("pi-lsp-enablement")).toBe(other);
		expect(expandOnClick).not.toHaveBeenCalled();
	});

	it("other pi methods keep their this", () => {
		const { pi, wrapped } = setup();
		wrapped.appendEntry(ENTRY_TYPE);
		expect(pi.calls).toEqual([`append:${ENTRY_TYPE}`]);
	});
});
