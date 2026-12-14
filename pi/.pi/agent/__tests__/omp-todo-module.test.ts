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
	const tui = { requestRender: vi.fn(), terminal: { rows: 40 } };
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
		mouse: (e: object) => widget.handleMouse({ type: "click", button: "left", x: 0, y: 0, ...e }),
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

	/**
	 * Expand: a left click on the widget, or /todo expand, switches between the
	 * collapsed and the expanded view. Other mouse events stay with pi, so the
	 * wheel scrolls and a drag selects text. A new list starts collapsed.
	 */
	/**
	 * When to start a list: a rule in the system prompt (OMP has one too). It is a
	 * section, because SYSTEM.md replaces pi's default prompt and with it the tool
	 * guidelines (Fable F1). Baseline without it: 0/5 lists after "go".
	 */
	it("before_agent_start adds a todo section with the rules for when to start a list", () => {
		const m = load();
		const event = { systemPromptOptions: { sections: {} as Record<string, string> } };
		m.handlers.before_agent_start(event, m.ctx);
		expect(event.systemPromptOptions.sections.todo).toBe(
			[
				'- Approved plan ("go"): init todo with the plan subtasks, in the same message as the first change.',
				"- New subject with a list of user items: init again; init replaces the old list.",
				"- No todo for questions, triage, or one-step work.",
			].join("\n"),
		);
	});

	describe("expand", () => {
		const eight = async () => {
			const m = load();
			m.start();
			await m.call({ op: "init", items: ["a", "b", "c", "d", "e", "f", "g", "h"] });
			return m;
		};

		it("a left click switches the view and is handled", async () => {
			const m = await eight();
			expect(m.lines()).toHaveLength(7); // collapsed: 5 tasks + "… 3 more tasks"
			expect(m.mouse({})).toEqual({ handled: true });
			expect(m.lines()).toHaveLength(9);
			m.mouse({});
			expect(m.lines()).toHaveLength(7);
		});

		it("press, drag, wheel and other buttons are not handled and change nothing", async () => {
			const m = await eight();
			for (const e of [{ type: "press" }, { type: "release" }, { type: "drag" }, { type: "wheel", button: "none" }, { button: "right" }])
				expect(m.mouse(e)).toBeUndefined();
			expect(m.lines()).toHaveLength(7);
		});

		it("the expanded view is capped at half the terminal rows", async () => {
			const m = await eight();
			(m.tui as any).terminal.rows = 10;
			m.mouse({});
			expect(m.lines()).toHaveLength(5);
		});

		it("/todo expand switches the view, shows a hidden list, and says which view", async () => {
			const m = await eight();
			await m.commands.todo.handler("", m.ctx);
			await m.commands.todo.handler("expand", m.ctx);
			expect(m.lines()).toHaveLength(9);
			expect(m.ctx.ui.notify).toHaveBeenLastCalledWith("Todo list expanded", "info");
			await m.commands.todo.handler(" expand ", m.ctx);
			expect(m.lines()).toHaveLength(7);
			expect(m.ctx.ui.notify).toHaveBeenLastCalledWith("Todo list collapsed", "info");
		});

		it("a new list (init) starts collapsed; done keeps the view (Fable F3)", async () => {
			const m = await eight();
			m.mouse({});
			await m.call({ op: "done", task: "a" });
			expect(m.lines()).toHaveLength(9);
			await m.call({ op: "init", items: ["a", "b", "c", "d", "e", "f", "g", "h"] });
			expect(m.lines()).toHaveLength(7);
		});

		it("a hidden list ignores clicks", async () => {
			const m = await eight();
			await m.commands.todo.handler("", m.ctx);
			expect(m.mouse({})).toBeUndefined();
		});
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

	/**
	 * Reminders (OMP checkCompletion, after Fable review): when a run ends with open
	 * tasks and the model did tool work since the user's prompt or the last reminder,
	 * add a hidden reminder and ask for one more turn. At most 3 per user prompt.
	 * No reminder if the reply waits for the user, or the run failed or was aborted.
	 */
	describe("reminders", () => {
		const settle = (m: any, o: { outcome?: string; text?: string; entries?: object[] } = {}) =>
			m.handlers.agent_before_settle(
				{
					type: "agent_before_settle",
					outcome: o.outcome ?? "completed",
					entries: o.entries ?? [],
					continue: false,
					context: { contextMessages: [{ role: "user", content: "hi" }, { role: "assistant", content: [{ type: "text", text: o.text ?? "Done." }] }] },
				},
				m.ctx,
			);
		const work = (m: any) => m.handlers.turn_end({ type: "turn_end", outcome: "completed", toolResults: [{ toolName: "bash" }], entries: [], continue: false }, m.ctx);
		const prompt = (m: any, source = "interactive") => m.handlers.input({ type: "input", text: "x", source }, m.ctx);
		const open = async () => {
			const m = load();
			m.start();
			prompt(m);
			await m.call({ op: "init", items: ["a", "b"] });
			work(m);
			return m;
		};

		it("adds a hidden reminder after the other entries and continues", async () => {
			const m = await open();
			const r = await settle(m, { entries: [{ type: "custom", customType: "x" }] });
			expect(r.continue).toBe(true);
			expect(r.entries[0]).toEqual({ type: "custom", customType: "x" });
			expect(r.entries[1]).toMatchObject({ type: "custom_message", customType: "todo-reminder", display: false });
			expect(r.entries[1].content).toContain("You stopped with 2 open todo tasks");
			expect(r.entries[1].content).toContain("(Reminder 1/3)");
			expect(m.ctx.ui.notify).toHaveBeenLastCalledWith("Todo reminder 1/3: 2 open", "info");
		});

		it("needs tool work since the last reminder", async () => {
			const m = await open();
			expect(await settle(m)).toBeTruthy();
			expect(await settle(m)).toBeUndefined();
			work(m);
			expect((await settle(m)).entries[0].content).toContain("(Reminder 2/3)");
		});

		it("needs tool work since the user's prompt (a new subject)", async () => {
			const m = await open();
			prompt(m);
			expect(await settle(m)).toBeUndefined();
		});

		it("stops after 3, and a user prompt starts the count again", async () => {
			const m = await open();
			for (let i = 0; i < 3; i++) {
				work(m);
				expect(await settle(m)).toBeTruthy();
			}
			work(m);
			expect(await settle(m)).toBeUndefined();
			prompt(m);
			work(m);
			expect((await settle(m)).entries[0].content).toContain("(Reminder 1/3)");
		});

		it("an extension prompt does not start the count again (Fable F3)", async () => {
			const m = await open();
			for (let i = 0; i < 3; i++) {
				work(m);
				await settle(m);
			}
			prompt(m, "extension");
			work(m);
			expect(await settle(m)).toBeUndefined();
		});

		it("no reminder when the reply waits for the user", async () => {
			const m = await open();
			expect(await settle(m, { text: "Plan.\n\n- Q1 OK?\n\nRisk: none." })).toBeUndefined();
		});

		it("no reminder after an error or abort", async () => {
			const m = await open();
			expect(await settle(m, { outcome: "error" })).toBeUndefined();
			expect(await settle(m, { outcome: "aborted" })).toBeUndefined();
		});

		it("no reminder when all tasks are closed, or there is no list", async () => {
			const m = await open();
			await m.call({ op: "done", task: ["a", "b"] });
			expect(await settle(m)).toBeUndefined();
			const empty = load();
			empty.start();
			work(empty);
			expect(await settle(empty)).toBeUndefined();
		});
	});
});

