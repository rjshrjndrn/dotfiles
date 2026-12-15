/**
 * Collapse pi-lsp's "[lsp] edit diagnostics" entry to its heading line, like a tool row.
 * pi-lsp's own Collapsed View shows 10 detail lines after every edit batch.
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
}

function collapse(box: { children: any[] }, hint: string) {
	const [heading] = box.children;
	box.children.splice(1);
	// pi-tui Text keeps its text in a private field; without it, keep the heading as is.
	if (typeof heading?.text === "string" && typeof heading.setText === "function") heading.setText(heading.text + hint);
	return box;
}

export function withCollapsedLspEntry(pi: ExtensionAPI, deps: CollapseDeps): ExtensionAPI {
	const ours = () =>
		deps.expandOnClick((entry, options, theme) => {
			const box = deps.render(entry.data, options, theme);
			return box && (options.expanded ? box : collapse(box, deps.hint(theme)));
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
