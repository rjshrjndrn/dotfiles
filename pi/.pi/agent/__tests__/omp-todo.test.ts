import { describe, expect, it } from "vitest";
import { apply, type Phase, rebuild } from "../omp-lib/todo.ts";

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
