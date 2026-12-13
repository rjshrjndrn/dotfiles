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
