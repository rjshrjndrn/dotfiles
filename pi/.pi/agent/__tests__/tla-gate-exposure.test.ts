// tlc_check is a default tool: the first request declares it, so the model
// can run it when the gate blocks an edit, with no tool_search first.
import { describe, expect, it, vi } from "vitest";

vi.mock("@earendil-works/pi-coding-agent", () => ({
	CONFIG_DIR_NAME: ".pi",
	isToolCallEventType: (name: string, e: { toolName: string }) => e.toolName === name,
}));
vi.mock("typebox", () => ({
	Type: { Object: (x: unknown) => x, Optional: (x: unknown) => x, String: () => ({}), Boolean: () => ({}) },
}));

import tlaGate from "../extensions/tla-gate.ts";

describe("tlc_check exposure", () => {
	it("registers tlc_check as a default tool, not deferred", () => {
		const tools: { name: string; exposure?: string }[] = [];
		tlaGate({ on: () => {}, registerTool: (t: { name: string; exposure?: string }) => tools.push(t) } as never);
		const tool = tools.find((t) => t.name === "tlc_check");
		expect(tool).toBeDefined();
		expect(tool!.exposure).not.toBe("deferred");
	});
});
