import { describe, expect, it } from "vitest";
import { apply, asksUser, type Phase, rebuild, reminderText, renderTodo } from "../omp-lib/todo.ts";

/**
 * The todo list of one session. `apply` takes the old phases and one tool call,
 * and returns new phases or an error. It never changes the old phases: they are
 * kept by reference in older session entries (Fable F37).
 * After each change at most one task is in progress; if none is, the first
 * pending task starts.
 */

const ok = (phases: Phase[], params: object): Phase[] => {
	const r = apply(phases, params as any);
	if ("error" in r) throw new Error(r.error);
	return r.phases;
};
const status = (phases: Phase[]) => phases.flatMap((p) => p.tasks.map((t) => `${t.content}:${t.status}`));
const plan = () => ok([], { op: "init", list: [{ phase: "Investigate", items: ["a", "b"] }, { phase: "Fix", items: ["c"] }] });

describe("todo apply", () => {
	it("init with items makes one phase 'Tasks' and starts the first task", () => {
		expect(ok([], { op: "init", items: ["a", "b"] })).toEqual([
			{ name: "Tasks", tasks: [{ content: "a", status: "in_progress" }, { content: "b", status: "pending" }] },
		]);
	});

	it("init with a list keeps the phases in order and replaces the old list", () => {
		const p = ok(ok([], { op: "init", items: ["old"] }), { op: "init", list: [{ phase: "I", items: ["a"] }, { phase: "F", items: ["c"] }] });
		expect(p.map((x) => x.name)).toEqual(["I", "F"]);
		expect(status(p)).toEqual(["a:in_progress", "c:pending"]);
	});

	it("init rejects an empty list and duplicate tasks", () => {
		expect(apply([], { op: "init" })).toEqual({ error: expect.stringContaining("init needs") });
		expect(apply([], { op: "init", list: [{ phase: "I", items: ["a"] }, { phase: "F", items: ["a"] }] })).toEqual({
			error: expect.stringContaining('Duplicate task "a"'),
		});
	});

	it("done closes a task and the next pending task starts, across phases", () => {
		expect(status(ok(ok(plan(), { op: "done", task: "a" }), { op: "done", task: "b" }))).toEqual([
			"a:completed",
			"b:completed",
			"c:in_progress",
		]);
	});

	it("done out of order does not move the task in progress", () => {
		expect(status(ok(plan(), { op: "done", task: "b" }))).toEqual(["a:in_progress", "b:completed", "c:pending"]);
	});

	it("done and drop take an array of tasks", () => {
		expect(status(ok(plan(), { op: "drop", task: ["a", "b"] }))).toEqual(["a:abandoned", "b:abandoned", "c:in_progress"]);
	});

	it("an unknown task is an error that lists the open tasks, and nothing changes", () => {
		const p = plan();
		const r = apply(p, { op: "done", task: ["a", "zz"] });
		expect(r).toEqual({ error: 'Unknown task "zz". Open tasks: "a", "b", "c"' });
		expect(status(p)).toEqual(["a:in_progress", "b:pending", "c:pending"]);
	});

	it("append adds to the given phase, a new phase, or else the last phase", () => {
		let p = ok(plan(), { op: "append", items: ["d"] });
		p = ok(p, { op: "append", phase: "Investigate", items: ["e"] });
		p = ok(p, { op: "append", phase: "Verify", items: ["f"] });
		expect(p.map((x) => `${x.name}=${x.tasks.map((t) => t.content).join("")}`)).toEqual(["Investigate=abe", "Fix=cd", "Verify=f"]);
	});

	it("append rejects a duplicate and needs items", () => {
		expect(apply(plan(), { op: "append", items: ["c"] })).toEqual({ error: 'Duplicate task "c"' });
		expect(apply(plan(), { op: "append" })).toEqual({ error: "append needs items" });
	});

	it("append to an empty list starts the new task", () => {
		expect(status(ok([], { op: "append", items: ["a"] }))).toEqual(["a:in_progress"]);
	});

	it("view returns the same list", () => {
		const p = plan();
		expect(ok(p, { op: "view" })).toEqual(p);
	});

	it("never changes the old phases", () => {
		const p = plan();
		const before = JSON.stringify(p);
		ok(p, { op: "done", task: "a" });
		ok(p, { op: "append", phase: "Fix", items: ["x"] });
		expect(JSON.stringify(p)).toBe(before);
	});
});

/**
 * The list after resume, /reload or /tree: the newest todo result on the branch.
 * Errors and views do not count; a result with a bad shape is skipped.
 */
describe("todo rebuild", () => {
	const result = (details: unknown, extra: object = {}) => ({
		type: "message",
		message: { role: "toolResult", toolName: "todo", isError: false, details, ...extra },
	});
	const one = (content: string, s = "in_progress") => [{ name: "Tasks", tasks: [{ content, status: s }] }];

	it("takes the newest todo result", () => {
		expect(rebuild([result({ op: "init", phases: one("a") }), result({ op: "done", phases: one("b") })] as any)).toEqual(one("b"));
	});

	it("skips errors, views, other tools, other entries and bad shapes", () => {
		const entries = [
			result({ op: "init", phases: one("good") }),
			result({ op: "done", phases: one("err") }, { isError: true }),
			result({ op: "view", phases: one("view") }),
			result({ op: "init", phases: one("other") }, { toolName: "read" }),
			result({ op: "init", phases: [{ name: "Tasks", tasks: [{ content: "x", status: "blocked" }] }] }),
			result(undefined),
			{ type: "session_info", name: "x" },
		];
		expect(rebuild(entries as any)).toEqual(one("good"));
	});

	it("is empty when the branch has no todo result", () => {
		expect(rebuild([])).toEqual([]);
	});
});

/**
 * The widget above the input bar (OMP's collapsed view). Progress counts all
 * phases; the window starts at the active phase (the first with open tasks).
 * The active phase shows all its tasks when they are 6 or fewer, else its last
 * closed task and at most 5 open tasks, in task order; up to
 * 4 later phases show only their title. One phase: tasks hang off TODO.
 *   TODO 1/4
 *   ├─ II. Fix · 0/2
 *   │  ├─ ☐ c
 *   │  └─ ☐ d
 *   └─ III. Verify · 0/1
 */
describe("renderTodo", () => {
	const theme = { fg: (_c: string, s: string) => s, bold: (s: string) => s, strikethrough: (s: string) => `~${s}~` } as any;
	const ui = { truncateToWidth: (s: string, w: number) => s.slice(0, w), visibleWidth: (s: string) => s.length };
	const render = (p: Phase[], width = 80) => renderTodo(p, width, theme, ui);
	const init = (list: [string, string[]][]) => ok([], { op: "init", list: list.map(([phase, items]) => ({ phase, items })) });

	it("no tasks, no lines", () => {
		expect(render([])).toEqual([]);
	});

	it("one phase of at most 6 tasks: all tasks in order, closed ones struck", () => {
		const p = ok(ok(ok([], { op: "init", items: ["a", "b", "c"] }), { op: "done", task: "a" }), { op: "drop", task: "c" });
		expect(render(p)).toEqual([" TODO 2/3", " ├─ ☑ ~a~", " ├─ ☐ b", " └─ ☒ ~c~"]);
	});

	it("many phases: the window starts at the active phase, after one row for the closed phases", () => {
		const p = ok(init([["Investigate", ["a"]], ["Fix", ["c", "d"]], ["Verify", ["e"]]]), { op: "done", task: "a" });
		expect(render(p)).toEqual([" TODO 1/4", " ├─ ✓ I done · 1/1", " ├─ II. Fix · 0/2", " │  ├─ ☐ c", " │  └─ ☐ d", " └─ III. Verify · 0/1"]);
	});

	it("several closed phases share one row with their range", () => {
		const p = ok(init([["A", ["a1", "a2"]], ["B", ["b"]], ["C", ["c1", "c2", "c3"]], ["D", ["d"]]]), { op: "done", task: ["a1", "a2", "b", "c1", "c2", "c3"] });
		expect(render(p)).toEqual([" TODO 6/7", " ├─ ✓ I–III done · 6/6", " └─ IV. D · 0/1", "    └─ ☐ d"]);
	});

	it("the active phase shows its last closed task and at most 5 open tasks", () => {
		const p = ok(ok([], { op: "init", items: ["a", "b", "c", "d", "e", "f", "g", "h", "i"] }), { op: "done", task: ["a", "b"] });
		expect(render(p)).toEqual([" TODO 2/9", " ├─ ☑ ~b~", " ├─ ☐ c", " ├─ ☐ d", " ├─ ☐ e", " ├─ ☐ f", " ├─ ☐ g", " └─ … 2 more tasks"]);
	});

	it("6 open tasks show all 6, because a summary line would hide only 1", () => {
		expect(render(ok([], { op: "init", items: ["a", "b", "c", "d", "e", "f"] }))).toHaveLength(7);
	});

	it("up to 4 later phases, then a summary", () => {
		const p = init(["A", "B", "C", "D", "E", "F", "G"].map((n) => [n, [n.toLowerCase()]] as [string, string[]]));
		expect(render(p).slice(-3)).toEqual([" ├─ IV. D · 0/1", " ├─ V. E · 0/1", " └─ … 2 more stages"]);
	});

	it("all closed: the last phase stays in view", () => {
		const p = ok(init([["A", ["a"]], ["B", ["b"]]]), { op: "done", task: ["a", "b"] });
		expect(render(p)).toEqual([" TODO 2/2", " ├─ ✓ I done · 1/1", " └─ II. B · 1/1", "    └─ ☑ ~b~"]);
	});

	/** Expanded (click on the widget): every phase and task, capped at maxRows lines around the task in progress (Fable F1). */
	const wide = (p: Phase[], maxRows = 40) => renderTodo(p, 80, theme, ui, { expanded: true, maxRows });

	it("expanded: every phase with all its tasks, no summary rows", () => {
		const p = ok(init([["A", ["a1", "a2"]], ["B", ["b"]], ["C", ["c"]]]), { op: "done", task: ["a1", "a2"] });
		expect(wide(p)).toEqual([
			" TODO 2/4",
			" ├─ I. A · 2/2",
			" │  ├─ ☑ ~a1~",
			" │  └─ ☑ ~a2~",
			" ├─ II. B · 0/1",
			" │  └─ ☐ b",
			" └─ III. C · 0/1",
			"    └─ ☐ c",
		]);
	});

	it("expanded: one phase shows all its tasks, more than the collapsed 6", () => {
		const p = ok([], { op: "init", items: ["a", "b", "c", "d", "e", "f", "g", "h"] });
		expect(wide(p)).toHaveLength(9);
	});

	it("expanded: over maxRows, a window keeps the task in progress, with a count above and below", () => {
		const items = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"];
		const p = ok(ok([], { op: "init", items }), { op: "done", task: ["a", "b", "c", "d", "e"] });
		expect(wide(p, 6)).toEqual([" TODO 5/10", " … 4 more rows", " ├─ ☑ ~e~", " ├─ ☐ f", " ├─ ☐ g", " … 3 more rows"]);
	});

	it("expanded: the window at the top has only a count below", () => {
		const p = ok([], { op: "init", items: ["a", "b", "c", "d", "e", "f"] });
		expect(wide(p, 4)).toEqual([" TODO 0/6", " ├─ ☐ a", " ├─ ☐ b", " … 4 more rows"]);
	});

	it("cuts lines to the width", () => {
		expect(render(ok([], { op: "init", items: ["a very long task name"] }), 12)).toEqual([" TODO 0/1", " └─ ☐ a very"]);
	});
});

/**
 * Reminders: when the model stops with open tasks, it gets a hidden reminder
 * (OMP todo-tracker checkCompletion). The text must not order it to go on:
 * the user often wants a stop for approval (Fable F1).
 */
describe("reminderText", () => {
	it("lists only the open tasks by phase, with the count", () => {
		const phases: Phase[] = [
			{ name: "A", tasks: [{ content: "a1", status: "completed" }, { content: "a2", status: "in_progress" }] },
			{ name: "B", tasks: [{ content: "b1", status: "abandoned" }] },
			{ name: "C", tasks: [{ content: "c1", status: "pending" }] },
		];
		expect(reminderText(phases, 1, 3)).toBe(
			"<system-reminder>\n" +
				"You stopped with 2 open todo tasks:\n- A\n  - a2\n- C\n  - c1\n\n" +
				"If they are done, mark them done or drop them. If you wait for the user or a background subagent, " +
				'or the user changed the subject, reply "Waiting: <reason>" and stop. Otherwise continue.\n' +
				"(Reminder 1/3)\n</system-reminder>",
		);
	});

	it("uses the singular for one task", () => {
		expect(reminderText([{ name: "A", tasks: [{ content: "a", status: "pending" }] }], 2, 3)).toContain("with 1 open todo task:\n");
	});
});

describe("asksUser", () => {
	it.each([
		["a question in the middle", "Plan.\n\n- Q29 Should I add it?\n\nI did not check X."],
		["a question at the end", "Do you confirm the push?"],
		["say go", 'Say "go" to start.\n\nRisk: none.'],
		["approval", "Waiting for your approval."],
		["confirm", "Please confirm the plan."],
	])("is true for %s", (_n, text) => expect(asksUser(text)).toBe(true));

	it.each([
		["a plain report", "Done. 8 tests pass."],
		["a ? inside a line", "The regex `a?b` works."],
		["empty", ""],
	])("is false for %s", (_n, text) => expect(asksUser(text)).toBe(false));
});
