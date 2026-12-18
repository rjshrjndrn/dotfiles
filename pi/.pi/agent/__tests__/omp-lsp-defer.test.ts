import { describe, expect, it } from "vitest";
import { withDeferredLspTools } from "../omp-lib/lsp-defer.ts";

/**
 * Lean start: the 10 lsp_* tools cost about 2.7K tokens in the cached head.
 * Spec: pi-lsp registers each lsp_* tool as deferred, so tool_search loads it
 * when a task needs it. Other tools keep their exposure. Post-edit diagnostics
 * do not use these tools.
 */

function capture() {
	const got: any[] = [];
	const pi = { registerTool: (t: any) => got.push(t), other: () => "same" };
	return { got, pi: withDeferredLspTools(pi as any) as any };
}

describe("withDeferredLspTools", () => {
	it.each(["direct", "codemode", undefined])("defers an lsp_* tool with exposure %s", (exposure) => {
		const { got, pi } = capture();
		pi.registerTool({ name: "lsp_hover", exposure, label: "LSP Hover" });
		expect(got).toEqual([{ name: "lsp_hover", exposure: "deferred", label: "LSP Hover" }]);
	});

	it("does not change a tool without the lsp_ prefix", () => {
		const { got, pi } = capture();
		const tool = { name: "read_lsp", exposure: "direct" };
		pi.registerTool(tool);
		expect(got[0]).toBe(tool);
	});

	it("passes other calls to pi", () => {
		expect(capture().pi.other()).toBe("same");
	});
});
