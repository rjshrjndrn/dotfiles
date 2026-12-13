/**
 * The todo list of one session (ported from oh-my-pi tools/todo.ts, smaller).
 * Pure: `apply` returns new phases and never changes the old ones, because older
 * session entries keep them by reference.
 */
export type Status = "pending" | "in_progress" | "completed" | "abandoned";
export type Task = { content: string; status: Status };
export type Phase = { name: string; tasks: Task[] };
export type Params = {
	op: "init" | "done" | "drop" | "append" | "view";
	list?: { phase: string; items: string[] }[];
	items?: string[];
	task?: string | string[];
	phase?: string;
};

export const isClosed = (t: Task) => t.status === "completed" || t.status === "abandoned";

/** At most one task in progress; if none is, the first pending task starts. */
function normalize(phases: Phase[]): Phase[] {
	const tasks = phases.flatMap((p) => p.tasks);
	tasks.filter((t) => t.status === "in_progress").slice(1).forEach((t) => (t.status = "pending"));
	if (!tasks.some((t) => t.status === "in_progress")) {
		const next = tasks.find((t) => t.status === "pending");
		if (next) next.status = "in_progress";
	}
	return phases;
}

const copy = (phases: Phase[]): Phase[] => phases.map((p) => ({ name: p.name, tasks: p.tasks.map((t) => ({ ...t })) }));

function duplicate(items: string[], existing: Set<string>): string | undefined {
	const seen = new Set(existing);
	for (const item of items) {
		if (seen.has(item)) return `Duplicate task "${item}"`;
		seen.add(item);
	}
}

export function apply(old: Phase[], params: Params): { phases: Phase[] } | { error: string } {
	const phases = copy(old);
	switch (params.op) {
		case "view":
			return { phases };
		case "init": {
			const list = params.list?.length ? params.list : params.items?.length ? [{ phase: params.phase || "Tasks", items: params.items }] : [];
			if (!list.some((l) => l.items?.length)) return { error: "init needs items or a list of {phase, items}" };
			const dup = duplicate(list.flatMap((l) => l.items), new Set());
			if (dup) return { error: dup };
			return { phases: normalize(list.map((l) => ({ name: l.phase || "Tasks", tasks: l.items.map((content) => ({ content, status: "pending" as Status })) }))) };
		}
		case "append": {
			if (!params.items?.length) return { error: "append needs items" };
			const dup = duplicate(params.items, new Set(phases.flatMap((p) => p.tasks.map((t) => t.content))));
			if (dup) return { error: dup };
			const name = params.phase || phases.at(-1)?.name || "Tasks";
			let phase = phases.find((p) => p.name === name);
			if (!phase) phases.push((phase = { name, tasks: [] }));
			phase.tasks.push(...params.items.map((content) => ({ content, status: "pending" as Status })));
			return { phases: normalize(phases) };
		}
		case "done":
		case "drop": {
			const names = [params.task ?? []].flat();
			if (!names.length) return { error: `${params.op} needs a task` };
			const all = phases.flatMap((p) => p.tasks);
			const missing = names.find((n) => !all.some((t) => t.content === n));
			if (missing) {
				const open = all.filter((t) => !isClosed(t)).map((t) => `"${t.content}"`).join(", ");
				return { error: `Unknown task "${missing}". Open tasks: ${open || "none"}` };
			}
			for (const t of all) if (names.includes(t.content)) t.status = params.op === "done" ? "completed" : "abandoned";
			return { phases: normalize(phases) };
		}
		default:
			return { error: `Unknown op "${(params as { op: string }).op}"` };
	}
}

const STATUSES = new Set(["pending", "in_progress", "completed", "abandoned"]);
const isPhases = (v: unknown): v is Phase[] =>
	Array.isArray(v) &&
	v.every((p) => typeof p?.name === "string" && Array.isArray(p.tasks) && p.tasks.every((t: any) => typeof t?.content === "string" && STATUSES.has(t.status)));

/** The list on this branch: the newest successful todo result that changed it. */
export function rebuild(entries: { type: string; message?: any }[]): Phase[] {
	for (let i = entries.length - 1; i >= 0; i--) {
		const m = entries[i].type === "message" ? entries[i].message : undefined;
		if (m?.role !== "toolResult" || m.toolName !== "todo" || m.isError || m.details?.op === "view") continue;
		if (isPhases(m.details?.phases)) return copy(m.details.phases);
	}
	return [];
}

const ACTIVE_TASKS = 5;
const LATER_PHASES = 4;
const ROMAN: [number, string][] = [[10, "X"], [9, "IX"], [5, "V"], [4, "IV"], [1, "I"]];
const roman = (n: number) => ROMAN.reduce((s, [v, r]) => { for (; n >= v; n -= v) s += r; return s; }, "");
const more = (n: number, what: string) => `… ${n} more ${what}${n === 1 ? "" : "s"}`;

export type Measure = { truncateToWidth(s: string, w: number): string; visibleWidth(s: string): number };

/** The active phase's rows in task order: all when they fit, else its last closed task and at most 5 open tasks. */
function activeTasks(tasks: Task[]): { tasks: Task[]; hidden: number } {
	if (tasks.length <= ACTIVE_TASKS + 1) return { tasks, hidden: 0 };
	const open = tasks.filter((t) => !isClosed(t));
	if (!open.length) return { tasks: tasks.slice(-ACTIVE_TASKS - 1), hidden: 0 };
	const start = Math.max(0, open.findIndex((t) => t.status === "in_progress"));
	// A summary line that hides only 1 task costs the same as that task.
	const shown = open.length <= ACTIVE_TASKS + 1 ? open : open.slice(start, start + ACTIVE_TASKS);
	const keep = new Set([...tasks.filter(isClosed).slice(-1), ...shown]);
	return { tasks: tasks.filter((t) => keep.has(t)), hidden: open.length - shown.length };
}

/** At most `max` lines that keep line `focus`, with a count line for those cut above and below. */
function fit(lines: string[], max: number, focus: number, note: (n: number) => string): string[] {
	if (lines.length <= max) return lines;
	for (let k = max - 1; k > 0; k--) {
		const start = Math.max(0, Math.min(focus - 1, lines.length - k));
		const above = start;
		const below = lines.length - start - k;
		if (k + (above ? 1 : 0) + (below ? 1 : 0) <= max)
			return [...(above ? [note(above)] : []), ...lines.slice(start, start + k), ...(below ? [note(below)] : [])];
	}
	return lines.slice(0, max);
}

/**
 * The widget lines: TODO done/total, then the window from the active phase.
 * Expanded: every phase and task, at most maxRows lines around the task in progress.
 */
export function renderTodo(
	all: Phase[],
	width: number,
	theme: any,
	ui: Measure,
	{ expanded = false, maxRows = Infinity }: { expanded?: boolean; maxRows?: number } = {},
): string[] {
	const phases = all.filter((p) => p.tasks.length);
	if (!phases.length) return [];
	const tasks = phases.flatMap((p) => p.tasks);
	const branch = (s: string) => theme.fg("dim", s);
	const task = (t: Task) => {
		const [color, box] = { pending: ["dim", "☐"], in_progress: ["accent", "☐"], completed: ["success", "☑"], abandoned: ["error", "☒"] }[t.status];
		return theme.fg(color, `${box} ${isClosed(t) ? theme.strikethrough(t.content) : t.content}`);
	};
	/** Rows under one parent: ├─ for each but the last, └─ for the last; children under a row get │ or blank. */
	const tree = (rows: { text: string; children?: string[] }[], pad: string): string[] =>
		rows.flatMap((r, i) => {
			const last = i === rows.length - 1;
			return [pad + branch(last ? "└─ " : "├─ ") + r.text, ...(r.children ?? []).map((c) => pad + branch(last ? "   " : "│  ") + c)];
		});
	const taskRows = (p: Phase) => {
		const { tasks, hidden } = expanded ? { tasks: p.tasks, hidden: 0 } : activeTasks(p.tasks);
		return [...tasks.map((t) => ({ text: task(t) })), ...(hidden ? [{ text: theme.fg("muted", more(hidden, "task")) }] : [])];
	};

	const head = ` ${theme.bold(theme.fg("accent", "TODO"))} ${theme.fg("muted", `${tasks.filter(isClosed).length}/${tasks.length}`)}`;
	let rows;
	if (phases.length === 1) rows = taskRows(phases[0]);
	else {
		const first = phases.findIndex((p) => p.tasks.some((t) => !isClosed(t)));
		const active = first < 0 ? phases.length - 1 : first;
		const start = expanded ? 0 : active;
		const end = expanded ? phases.length : Math.min(phases.length, active + 1 + LATER_PHASES);
		rows = phases.slice(start, end).map((p, k) => {
			const i = start + k;
			const name = `${roman(i + 1)}. ${p.name}`;
			const title = i === active ? theme.bold(theme.fg("accent", name)) : theme.fg("muted", name);
			const text = `${title}${theme.fg("dim", ` · ${p.tasks.filter(isClosed).length}/${p.tasks.length}`)}`;
			return expanded || i === active ? { text, children: tree(taskRows(p), "") } : { text };
		});
		if (end < phases.length) rows.push({ text: theme.fg("muted", more(phases.length - end, "stage")) });
		if (start > 0) {
			// One row so the closed tasks that TODO n/m counts are not invisible.
			const n = phases.slice(0, active).reduce((sum, p) => sum + p.tasks.length, 0);
			const range = active === 1 ? "I" : `I–${roman(active)}`;
			rows.unshift({ text: theme.fg("dim", `✓ ${range} done · ${n}/${n}`) });
		}
	}
	let body = tree(rows, " ");
	if (expanded) {
		const current = tasks.find((t) => t.status === "in_progress");
		const focus = current ? body.findIndex((l) => l.includes(task(current))) : 0;
		body = fit(body, maxRows - 1, focus, (n) => " " + theme.fg("muted", more(n, "row")));
	}
	return [head, ...body].map((l) => ui.truncateToWidth(l, width));
}

const MARK: Record<Status, string> = { pending: "[ ]", in_progress: "[>]", completed: "[x]", abandoned: "[-]" };

/** Hidden reminder when the model stops with open tasks. Not an order to go on: the user may want a stop (Fable F1). */
export function reminderText(phases: Phase[], n: number, max: number): string {
	const open = phases.map((p) => ({ name: p.name, tasks: p.tasks.filter((t) => !isClosed(t)) })).filter((p) => p.tasks.length);
	const count = open.reduce((sum, p) => sum + p.tasks.length, 0);
	const list = open.map((p) => `- ${p.name}\n${p.tasks.map((t) => `  - ${t.content}`).join("\n")}`).join("\n");
	return (
		`<system-reminder>\nYou stopped with ${count} open todo task${count === 1 ? "" : "s"}:\n${list}\n\n` +
		"If they are done, mark them done or drop them. If you wait for the user or a background subagent, " +
		'or the user changed the subject, reply "Waiting: <reason>" and stop. Otherwise continue.\n' +
		`(Reminder ${n}/${max})\n</system-reminder>`
	);
}

/** True if the reply waits for the user. Errs to true: a missed reminder costs nothing, a wrong one costs a turn. */
export const asksUser = (text: string) => /\?\s*$/m.test(text) || /\b(approv|confirm|go ahead)|\bsay "?go\b/i.test(text);

/** The list as the model reads it in the tool result. */
export function listText(phases: Phase[]): string {
	const tasks = phases.flatMap((p) => p.tasks);
	if (!tasks.length) return "Todo: empty";
	const body = phases.filter((p) => p.tasks.length).flatMap((p) => [p.name, ...p.tasks.map((t) => `  ${MARK[t.status]} ${t.content}`)]);
	return [`Todo ${tasks.filter(isClosed).length}/${tasks.length}`, ...body].join("\n");
}
