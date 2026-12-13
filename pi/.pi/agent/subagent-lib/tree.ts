// The subagent tree above the input bar: one block per child.
import { type Measure, formatLine } from "../omp-lib/line.ts";
import { type Entry, age, short } from "./run.ts";

const shortId = (id: string) => id.split("-").slice(0, 2).join("-"); // sub-1-<ts>-<hex> → sub-1

function block(e: Entry, now: number, width: number, theme: any, ui: Measure): string[] {
	const running = e.state === "running";
	const glyph = running ? theme.fg("accent", "⧗") : e.state === "done" ? theme.fg("success", "✓") : theme.fg("error", "✗");
	const head = ` ${glyph} ${shortId(e.id)}${e.session ? ` [${e.session}]` : ""} ${short(e.model)} ${theme.fg("muted", age((e.endedAt ?? now) - e.startedAt))}`;
	if (!running) {
		const cost = e.cost === undefined ? "" : ` ${theme.fg("muted", `$${e.cost.toFixed(2)}`)}`;
		return [ui.truncateToWidth(head + cost, width)];
	}
	const lines = [ui.truncateToWidth(`${head} "${e.task.replace(/\s+/g, " ")}"`, width)];
	const earlier = e.callCount - e.calls.length;
	if (earlier > 0) lines.push(` ├─ ${theme.fg("muted", `+${earlier} earlier`)}`);
	e.calls.forEach((c, i) => lines.push(formatLine(c, theme, i === e.calls.length - 1 ? " └─ " : " ├─ ", width, ui)));
	return lines;
}

/** Running children first (oldest first), then finished ones. Whole blocks only; the rest is "+N more subagents". */
export function formatTree(entries: Entry[], now: number, width: number, theme: any, ui: Measure, maxLines = 12): string[] {
	const byStart = (a: Entry, b: Entry) => a.startedAt - b.startedAt;
	const ordered = [
		...entries.filter((e) => e.state === "running").sort(byStart),
		...entries.filter((e) => e.state !== "running").sort((a, b) => (a.endedAt ?? 0) - (b.endedAt ?? 0)),
	];
	const blocks = ordered.map((e) => block(e, now, width, theme, ui));
	if (blocks.flat().length <= maxLines) return blocks.flat();
	const out: string[] = [];
	let shown = 0;
	while (shown < blocks.length && out.length + blocks[shown].length <= maxLines - 1) out.push(...blocks[shown++]);
	out.push(` ${theme.fg("muted", `+${blocks.length - shown} more subagents`)}`);
	return out;
}

/** Saved with a background result message, so resume draws the same line. Old messages have only the id. */
export type ResultDetails = Partial<Pick<Entry, "state" | "model" | "task" | "startedAt" | "endedAt" | "cost" | "session">> & { id: string };

/** A collapsed result message: one row line, the cost after the duration. */
export function resultLine(d: ResultDetails, timestamp: number, width: number, theme: any, ui: Measure): string {
	const failed = d.state === "failed" || d.state === "killed";
	const task = d.task ? ` "${d.task.replace(/\s+/g, " ")}"` : "";
	const cost = d.cost === undefined ? "" : ` ${theme.fg("muted", `$${d.cost.toFixed(2)}`)}`;
	const line = {
		tool: "subagent",
		label: shortId(d.id) + (d.session ? ` [${d.session}]` : "") + task,
		time: d.endedAt ?? timestamp,
		status: failed ? "error" : "ok",
		error: failed ? d.state : undefined,
		durationMs: d.startedAt !== undefined && d.endedAt !== undefined ? d.endedAt - d.startedAt : undefined,
	} as const;
	return formatLine(line, theme, " ", width - ui.visibleWidth(cost), ui) + cost;
}
