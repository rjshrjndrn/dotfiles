/**
 * lsp defer: the 10 lsp_* tools cost about 2.7K tokens in the cached head.
 * Register them as deferred, so tool_search loads one when a task needs it.
 * Post-edit diagnostics do not use these tools and stay on.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export function withDeferredLspTools(pi: ExtensionAPI): ExtensionAPI {
	return new Proxy(pi, {
		get(target, key) {
			if (key === "registerTool") {
				return (tool: any) => target.registerTool(tool?.name?.startsWith("lsp_") ? { ...tool, exposure: "deferred" } : tool);
			}
			const value = Reflect.get(target, key);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
}
