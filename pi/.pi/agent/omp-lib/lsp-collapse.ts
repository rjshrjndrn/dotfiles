/**
 * Collapse pi-lsp's "[lsp] edit diagnostics" entry to one plain line, like a tool row:
 * no box and no background. pi-lsp's own Collapsed View shows 10 detail lines in a box.
 * Expanded (ctrl+o or click) shows pi-lsp's full view. pi-tui parts come in as deps, so
 * tests need no pi install. Spec: __tests__/omp-lsp-collapse.test.ts.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export const ENTRY_TYPE = "pi-lsp-post-edit-diagnostics";

type Renderer = (entry: { data?: unknown }, options: { expanded: boolean }, theme: any) => any;

export interface CollapseDeps {
	/** pi-lsp's renderer; undefined when the data is not valid. Returns a Box: heading first. */
	render: (data: unknown, options: { expanded: boolean }, theme: any) => { children: any[] } | undefined;
	/** pi-utils expandEntryOnClick: a click toggles the view, as on tool rows. */
	expandOnClick: (r: Renderer) => Renderer;
	/** pi-utils summaryExpandHint: " (ctrl+o to expand)". */
	hint: (theme: any) => string;
	/** One plain line, padded like the box: pi-tui new Text(text, 1, 0). */
	line: (text: string) => any;
}

function collapse(box: { children: any[] }, hint: string, line: CollapseDeps["line"]) {
	const [heading] = box.children;
	// pi-tui Text keeps its text in a private field; without it, keep the heading as is.
	return typeof heading?.text === "string" ? line(heading.text + hint) : heading;
}

export function withCollapsedLspEntry(pi: ExtensionAPI, deps: CollapseDeps): ExtensionAPI {
	const ours = () =>
		deps.expandOnClick((entry, options, theme) => {
			const box = deps.render(entry.data, options, theme);
			return box && (options.expanded ? box : collapse(box, deps.hint(theme), deps.line));
		});
	return new Proxy(pi, {
		get(target, key) {
			if (key === "registerEntryRenderer") {
				return (type: string, renderer: Renderer) => target.registerEntryRenderer(type, type === ENTRY_TYPE ? ours() : renderer);
			}
			const value = Reflect.get(target, key);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
}
