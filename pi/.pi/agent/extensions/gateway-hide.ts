/**
 * Keep the pi-mcp-adapter `mcp` gateway out of the declared tools (about 1.4K
 * tokens). MCP tools stay callable through codemode and tool_search.
 * Spec: gateway-hide-lib/model/GatewayHide.tla.
 *
 * The adapter registers the gateway again when its description changes, and
 * a new registration turns it on. So hide it at session_start and at each run.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { withoutGateway } from "../gateway-hide-lib/hide.ts";

export default function gatewayHide(pi: ExtensionAPI) {
	const hide = () => {
		const next = withoutGateway(pi.getActiveTools());
		if (next) pi.setActiveTools(next);
	};
	pi.on("session_start", hide);
	pi.on("before_agent_start", () => {
		hide();
	});
}
