// One activity line ("19:45:55 ✓ read <label> 5ms"), shared by compact tool rows and the subagent tree.
import { extractIntent } from "./intent.ts";

export type Status = "pending" | "ok" | "error";
export type Activity = { tool: string; label: string; time?: number; status: Status; durationMs?: number; error?: string };
export type Measure = { truncateToWidth: (text: string, width: number) => string; visibleWidth: (text: string) => number };

export const GLYPH: Record<Status, [string, string]> = { pending: ["muted", "…"], ok: ["success", "✓"], error: ["error", "✗"] };

const clean = (s: string) =>
	s.replace(/\u001b\[[0-9;]*[A-Za-z]/g, "").trim().split("\n")[0].replace(/[\t\r ]+/g, " ").trim();

/** The intent, else the first string arg (not "i"): one clean line. */
export function callLabel(args: Record<string, unknown> | undefined, useIntent: boolean): string {
	if (useIntent) {
		const { intent } = extractIntent(args);
		if (intent) return clean(intent);
	}
	const first = Object.entries(args ?? {}).find(([k, v]) => k !== "i" && typeof v === "string");
	return first ? clean(first[1] as string) : "";
}

/** "[exit code N]" for bash, else the first non-empty line. */
export function errorSummary(text: string): string | undefined {
	const exit = /Command exited with code (\d+)\s*$/.exec(text);
	if (exit) return `[exit code ${exit[1]}]`;
	const first = text.split("\n").map(clean).find(Boolean);
	return first || undefined;
}

export function formatDuration(ms: number | undefined): string {
	if (ms === undefined) return "";
	if (ms < 1000) return `${Math.round(ms)}ms`;
	if (ms < 59950) return `${(ms / 1000).toFixed(1)}s`;
	const s = Math.round(ms / 1000);
	return `${Math.floor(s / 60)}m${s % 60}s`;
}

export const clock = (t: number) => {
	const d = new Date(t);
	return [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, "0")).join(":");
};

/** One line; only the label is cut, so error and duration stay visible. */
export function formatLine(line: Activity, theme: any, prefix: string, width: number, ui: Measure): string {
	const [color, glyph] = GLYPH[line.status];
	const head = prefix + [
		line.time === undefined ? "" : theme.fg("muted", clock(line.time)),
		theme.fg(color, glyph),
		theme.fg("accent", line.tool),
	].filter(Boolean).join(" ");
	const tail = [line.error ? theme.fg("error", `— ${line.error}`) : "", theme.fg("muted", formatDuration(line.durationMs))]
		.filter(Boolean).join(" ");
	const room = width - ui.visibleWidth(head) - ui.visibleWidth(tail) - 2;
	const label = room > 0 && line.label ? ui.truncateToWidth(line.label, room) : "";
	return ui.truncateToWidth([head, label, tail].filter(Boolean).join(" "), width);
}
