// Spec: model/GatewayHide.tla. The pi-mcp-adapter gateway tool.
export const GATEWAY = "mcp";

// The active tools without the gateway, or null when the gateway is off
// (then the caller must not call setActiveTools: each call adds a tool delta).
export function withoutGateway(active: string[]): string[] | null {
	if (!active.includes(GATEWAY)) return null;
	return active.filter((name) => name !== GATEWAY);
}
