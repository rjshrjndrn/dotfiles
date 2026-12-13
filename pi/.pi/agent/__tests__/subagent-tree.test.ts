import { describe, it, expect } from "vitest";
import { formatTree, resultLine } from "../subagent-lib/tree.ts";

/**
 * Subagent tree above the input bar. A running child shows a header and its
 * last calls; a finished child shows one line. Each line starts with one space.
 *   ⧗ sub-1 claude-haiku-4-5 5s "count to 10"
 *   ├─ +2 earlier
 *   ├─ 19:45:55 ✓ bash count 1.0s
 *   └─ 19:45:56 … bash count again
 *   ✓ sub-2 claude-haiku-4-5 14s $0.01
 */

const theme = { fg: (_c: string, s: string) => s } as any;
const ui = { truncateToWidth: (s: string, w: number) => s.slice(0, w), visibleWidth: (s: string) => s.length };
const T = new Date(2026, 0, 1, 19, 45, 55).getTime();
const entry = (n: number, o: object = {}) => ({
	id: `sub-${n}-mx1-ab12`, model: "anthropic/claude-haiku-4-5", task: "count to 10", cwd: "/tmp",
	startedAt: T, state: "running", calls: [], callCount: 0, ...o,
}) as any;
const call = (id: string, o: object = {}) => ({ id, tool: "bash", label: "count", time: T, status: "ok", durationMs: 1000, ...o });
const tree = (entries: any[], width = 200, maxLines?: number) => formatTree(entries, T + 5000, width, theme, ui, maxLines);

describe("formatTree", () => {
	it("no children, no lines", () => {
		expect(tree([])).toEqual([]);
	});

	it("a running child without calls is its header only", () => {
		expect(tree([entry(1)])).toEqual([' ⧗ sub-1 claude-haiku-4-5 5s "count to 10"']);
	});

	it("calls hang under the header; '+N earlier' only when calls were dropped", () => {
		const e = entry(1, { calls: [call("a"), call("b", { status: "pending", durationMs: undefined, label: "count again", time: T + 1000 })], callCount: 4 });
		expect(tree([e])).toEqual([
			' ⧗ sub-1 claude-haiku-4-5 5s "count to 10"',
			" ├─ +2 earlier",
			" ├─ 19:45:55 ✓ bash count 1.0s",
			" └─ 19:45:56 … bash count again",
		]);
		expect(tree([{ ...e, callCount: 2 }])[1]).toBe(" ├─ 19:45:55 ✓ bash count 1.0s");
	});

	it("a finished child is one line: ✓ or ✗, its fixed run time and cost", () => {
		const done = { state: "done", endedAt: T + 14000, cost: 0.012 };
		expect(tree([entry(2, done)])).toEqual([" ✓ sub-2 claude-haiku-4-5 14s $0.01"]);
		expect(tree([entry(3, { ...done, state: "failed", cost: undefined })])).toEqual([" ✗ sub-3 claude-haiku-4-5 14s"]);
		expect(tree([entry(4, { ...done, state: "killed" })])[0]).toMatch(/^ ✗ sub-4/);
	});

	it("running children first, oldest first; then finished ones", () => {
		const lines = tree([
			entry(1, { state: "done", endedAt: T + 1 }),
			entry(3, { startedAt: T + 2 }),
			entry(2, { startedAt: T + 1 }),
		]);
		expect(lines.map((l) => l.split(" ")[2])).toEqual(["sub-2", "sub-3", "sub-1"]);
	});

	it("no line is wider than the width; the task is cut, not the age", () => {
		const e = entry(1, { task: "a very long task that does not fit", calls: [call("a", { label: "x".repeat(80) })], callCount: 1 });
		const lines = tree([e], 40);
		for (const l of lines) expect(l.length).toBeLessThanOrEqual(40);
		expect(lines[0]).toBe(' ⧗ sub-1 claude-haiku-4-5 5s "a very lon');
	});

	it("over maxLines: whole blocks, running first, then '+N more subagents'; an exact fit has no such line", () => {
		const two = (n: number) => entry(n, { calls: [call(`c${n}`)], callCount: 1 }); // 2 lines each
		expect(tree([two(1), two(2)], 200, 4)).toHaveLength(4);
		expect(tree([two(1), two(2), two(3)], 200, 4)).toEqual([
			' ⧗ sub-1 claude-haiku-4-5 5s "count to 10"',
			" └─ 19:45:55 ✓ bash count 1.0s",
			" +2 more subagents",
		]);
	});
});

/**
 * A background result message, collapsed: one line in the row format, cost last.
 *   19:46:07 ✓ subagent sub-1 "count to 10" 1m12s $0.04
 * Old messages only have { id }: the message time and the id.
 */
describe("resultLine", () => {
	const done = { id: "sub-1-mx1-ab12", state: "done", task: "count\nto 10", startedAt: T, endedAt: T + 72000, cost: 0.04 };
	const line = (d: object, width = 200) => resultLine(d as any, T + 99000, width, theme, ui);

	it("a finished child: end time, glyph, id, task, duration, cost", () => {
		expect(line(done)).toBe(' 19:47:07 ✓ subagent sub-1 "count to 10" 1m12s $0.04');
	});

	it("a failed child shows the state as the error, and no cost when there is none", () => {
		expect(line({ ...done, state: "failed", cost: undefined, endedAt: T + 5000 })).toBe(
			' 19:46:00 ✗ subagent sub-1 "count to 10" — failed 5.0s',
		);
	});

	it("an old message with only an id uses the message time", () => {
		expect(line({ id: "sub-3-mx1-ab12" })).toBe(" 19:47:34 ✓ subagent sub-3");
	});

	it("a narrow line cuts the task, not the duration or the cost", () => {
		const l = line({ ...done, task: "a very long task ".repeat(10) }, 50);
		expect(l.length).toBeLessThanOrEqual(50);
		expect(l.endsWith(" 1m12s $0.04")).toBe(true);
	});
});

describe("session name", () => {
	it("the tree and the result line show a named session", () => {
		const e = { id: "sub-3-mx1-ab12", model: "anthropic/claude-fable-5-2", task: "t", cwd: "/", startedAt: T, state: "running", calls: [], callCount: 0, session: "review" };
		expect(formatTree([e] as any, T + 5000, 200, theme, ui)[0]).toContain("sub-3 [review] ");
		expect(resultLine({ id: "sub-3-mx1-ab12", session: "review" } as any, T, 200, theme, ui)).toBe(" 19:45:55 ✓ subagent sub-3 [review]");
	});
});
