/**
 * gateway-hide keeps the pi-mcp-adapter `mcp` gateway out of the declared
 * tools. Spec: gateway-hide-lib/model/GatewayHide.tla (GatewayHide.cfg).
 *
 * - HiddenAtRunStart: hide at session_start and at each run start, because
 *   the adapter registers mcp again, and a new registration turns it on.
 * - NoCollateral: remove only mcp, keep every other tool and its order.
 * - NoNeedlessSet: call setActiveTools only when mcp is on, so pi adds no
 *   tool delta to the transcript (prompt cache).
 */
import { describe, it, expect } from "vitest";
import { withoutGateway } from "../gateway-hide-lib/hide.ts";
import register from "../extensions/gateway-hide.ts";

describe("withoutGateway", () => {
	it("removes mcp and keeps the other tools in order", () => {
		expect(withoutGateway(["read", "mcp", "bash", "x"])).toEqual(["read", "bash", "x"]);
	});

	it("returns null when mcp is not on", () => {
		expect(withoutGateway(["read", "bash"])).toBeNull();
	});

	it("does not remove MCP tools that are not the gateway", () => {
		expect(withoutGateway(["mcp", "mcp__exa__web_search_exa"])).toEqual(["mcp__exa__web_search_exa"]);
	});
});

function fakePi(active: string[]) {
	const handlers: Record<string, Function> = {};
	const sets: string[][] = [];
	const pi = {
		on: (ev: string, h: Function) => (handlers[ev] = h),
		getActiveTools: () => [...active],
		setActiveTools: (names: string[]) => {
			sets.push([...names]);
			active = [...names];
		},
	};
	return { pi, handlers, sets, turnOn: (t: string) => active.push(t) };
}

describe("gateway-hide extension", () => {
	it.each(["session_start", "before_agent_start"])("hides mcp at %s", async (ev) => {
		const f = fakePi(["read", "mcp", "todo"]);
		register(f.pi as any);
		await f.handlers[ev]({}, {});
		expect(f.sets).toEqual([["read", "todo"]]);
	});

	it("hides mcp again at the next run after the adapter registers it again", async () => {
		const f = fakePi(["read", "mcp"]);
		register(f.pi as any);
		await f.handlers.session_start({}, {});
		f.turnOn("mcp");
		await f.handlers.before_agent_start({}, {});
		expect(f.sets).toEqual([["read"], ["read"]]);
	});

	it("keeps a tool that tool_search loaded", async () => {
		const f = fakePi(["read", "mcp"]);
		register(f.pi as any);
		await f.handlers.session_start({}, {});
		f.turnOn("acm_pin");
		f.turnOn("mcp");
		await f.handlers.before_agent_start({}, {});
		expect(f.sets.at(-1)).toEqual(["read", "acm_pin"]);
	});

	it("does not call setActiveTools when mcp is already off", async () => {
		const f = fakePi(["read"]);
		register(f.pi as any);
		await f.handlers.session_start({}, {});
		await f.handlers.before_agent_start({}, {});
		expect(f.sets).toEqual([]);
	});

	it("returns nothing from before_agent_start (no forced prompt)", async () => {
		const f = fakePi(["mcp"]);
		register(f.pi as any);
		expect(await f.handlers.before_agent_start({}, {})).toBeUndefined();
	});
});
