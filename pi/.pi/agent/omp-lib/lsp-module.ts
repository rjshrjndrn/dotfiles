/**
 * lsp: language servers for pi (@ian-pascoe/pi-lsp, npm dep in omp-lib/package.json).
 * After each edit/write, new diagnostics go into the tool result. Adds lsp_* tools.
 * Servers come from the "lsp" key in settings.json (make pi-lsp-gen).
 * The "[lsp] edit diagnostics" entry collapses to one line (lsp-collapse.ts).
 * The lsp_* tools are deferred; tool_search loads them (lsp-defer.ts).
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
// The packages have no "main" (pi loads pi-lsp via its "pi" field), so import the files.
import piLsp from "@ian-pascoe/pi-lsp/src/index.ts";
import {
	PostEditDiagnosticsEntryDataSchema,
	renderPostEditDiagnosticsEntry,
} from "@ian-pascoe/pi-lsp/src/lsp-post-edit-diagnostics-rendering.ts";
import { expandEntryOnClick, summaryExpandHint } from "@ian-pascoe/pi-utils/ui";
import { Value } from "typebox/value";
import { withCollapsedLspEntry } from "./lsp-collapse.ts";
import { withDeferredLspTools } from "./lsp-defer.ts";

export function lspModule(pi: ExtensionAPI) {
	piLsp(
		withCollapsedLspEntry(withDeferredLspTools(pi), {
			render: (data, options, theme) =>
				Value.Check(PostEditDiagnosticsEntryDataSchema, data)
					? (renderPostEditDiagnosticsEntry(data, options, theme) as any)
					: undefined,
			expandOnClick: expandEntryOnClick as any,
			hint: summaryExpandHint,
			line: (text) => new Text(text, 1, 0),
		}),
	);
}
