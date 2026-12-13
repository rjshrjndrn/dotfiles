import { describe, expect, it, vi } from "vitest";
// pi's packages load only inside pi; the schema is not under test.
vi.mock("@earendil-works/pi-ai", () => ({ StringEnum: () => ({}) }));
vi.mock("typebox", () => ({ Type: new Proxy({}, { get: () => () => ({}) }) }));

import { todoModule } from "../omp-lib/todo-module.ts";

/**
 * The todo module as pi drives it: a `todo` tool, the list in each result's
 * details, a widget above the input bar, and /todo to show or hide it.
 * A finished list goes away at the next user prompt. Subagent children get nothing.
 */

const theme = { fg: (_c: string, s: string) => s, bold: (s: string) => s, strikethrough: (s: string) => `~${s}~` };
const measure = { truncateToWidth: (s: string, w: number) => s.slice(0, w), visibleWidth: (s: string) => s.length };

function load(branch: object[] = [], env: Record<string, string> = {}) {
	const handlers: Record<string, Function> = {};
	const tools: Record<string, any> = {};
	const commands: Record<string, any> = {};
	let widget: any;
	const pi = {
		on: (e: string, h: Function) => (handlers[e] = h),
		registerTool: (t: any) => (tools[t.name] = t),
		registerCommand: (n: string, c: any) => (commands[n] = c),
	};
	todoModule(pi as any, measure, env);
	const tui = { requestRender: vi.fn() };
	const ctx = {
		hasUI: true,
		ui: { setWidget: (_k: string, f: any) => (widget = f(tui, theme)), notify: vi.fn() },
		sessionManager: { getBranch: () => branch },
	};
	const call = (params: object) => tools.todo.execute("id", params, undefined, undefined, ctx);
	return {
		tools, commands, handlers, ctx, tui, call,
		start: () => handlers.session_start({}, ctx),
		lines: () => widget?.render(80) ?? [],
	};
}

describe("todo module", () => {
	it("a subagent child gets no tool, command or handlers", () => {
		const m = load([], { PI_SUBAGENT: "1" });
		expect([Object.keys(m.tools), Object.keys(m.commands), Object.keys(m.handlers)]).toEqual([[], [], []]);
	});

	it("each result has the whole list in details and as text", async () => {
		const m = load();
		m.start();
		const r = await m.call({ op: "init", list: [{ phase: "Fix", items: ["a", "b"] }] });
		expect(r.details).toEqual({ op: "init", phases: [{ name: "Fix", tasks: [{ content: "a", status: "in_progress" }, { content: "b", status: "pending" }] }] });
		expect(r.content[0].text).toBe("Todo 0/2\nFix\n  [>] a\n  [ ] b");
		expect(m.lines()).toEqual([" TODO 0/2", " ├─ ☐ a", " └─ ☐ b"]);
		expect(m.tui.requestRender).toHaveBeenCalled();
	});

	it("two calls in one message (started together) both apply, in order", async () => {
		const m = load();
		const [, r2] = await Promise.all([m.call({ op: "init", items: ["a", "b"] }), m.call({ op: "done", task: "a" })]);
		expect(r2.details.phases[0].tasks.map((t: any) => t.status)).toEqual(["completed", "in_progress"]);
	});

	it("an error is an error result with the unchanged list", async () => {
		const m = load();
		await m.call({ op: "init", items: ["a"] });
		const r = await m.call({ op: "done", task: "zz" });
		expect(r.isError).toBe(true);
		expect(r.content[0].text).toBe('Error: Unknown task "zz". Open tasks: "a"\n\nTodo 0/1\nTasks\n  [>] a');
		expect((await m.call({ op: "view" })).details.phases[0].tasks[0].status).toBe("in_progress");
	});

	it("session_start rebuilds the list from the branch; a finished list stays hidden", () => {
		const entry = (status: string) => ({
			type: "message",
			message: { role: "toolResult", toolName: "todo", isError: false, details: { op: "done", phases: [{ name: "Tasks", tasks: [{ content: "a", status }] }] } },
		});
		const open = load([entry("in_progress")]);
		open.start();
		expect(open.lines()).toEqual([" TODO 0/1", " └─ ☐ a"]);
		const done = load([entry("completed")]);
		done.start();
		expect(done.lines()).toEqual([]);
	});

	it("session_tree rebuilds too", async () => {
		const branch: object[] = [];
		const m = load(branch);
		m.start();
		await m.call({ op: "init", items: ["a"] });
		m.handlers.session_tree({}, m.ctx);
		expect(m.lines()).toEqual([]);
	});

	it("a finished list goes away at the next prompt, and a change shows it again", async () => {
		const m = load();
		m.start();
		await m.call({ op: "init", items: ["a", "b"] });
		m.handlers.input({}, m.ctx);
		expect(m.lines()).toHaveLength(3); // still open
		await m.call({ op: "done", task: ["a", "b"] });
		expect(m.lines()).toHaveLength(3); // done, but shown until the next prompt
		m.handlers.input({}, m.ctx);
		expect(m.lines()).toEqual([]);
		await m.call({ op: "append", items: ["c"] });
		expect(m.lines()).toHaveLength(4);
	});

	it("/todo shows or hides the list", async () => {
		const m = load();
		m.start();
		await m.call({ op: "init", items: ["a"] });
		await m.commands.todo.handler("", m.ctx);
		expect(m.lines()).toEqual([]);
		expect(m.ctx.ui.notify).toHaveBeenLastCalledWith("Todo list hidden", "info");
		await m.commands.todo.handler("", m.ctx);
		expect(m.lines()).toHaveLength(2);
		expect(m.ctx.ui.notify).toHaveBeenLastCalledWith("Todo list shown", "info");
	});
});
