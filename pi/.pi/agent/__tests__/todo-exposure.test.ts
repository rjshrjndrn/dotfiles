// todo is a default tool: the first request declares it, so the model
// can start a step list in its plan reply, with no tool_search first.
import { describe, expect, it, vi } from "vitest";

vi.mock("@earendil-works/pi-ai", () => ({ StringEnum: () => ({}) }));
vi.mock("typebox", () => ({ Type: new Proxy({}, { get: () => () => ({}) }) }));

import { todoModule } from "../omp-lib/todo-module.ts";

describe("todo exposure", () => {
	it("registers todo as a default tool, not deferred", () => {
		const tools: { name: string; exposure?: string }[] = [];
		const pi = { on: () => {}, registerCommand: () => {}, registerTool: (t: { name: string; exposure?: string }) => tools.push(t) };
		const measure = { truncateToWidth: (s: string) => s, visibleWidth: (s: string) => s.length };
		todoModule(pi as never, measure, {});
		const tool = tools.find((t) => t.name === "todo");
		expect(tool).toBeDefined();
		expect(tool!.exposure).not.toBe("deferred");
	});
});
