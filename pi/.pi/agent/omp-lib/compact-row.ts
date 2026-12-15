// OMP compact rows: port of oh-my-pi display.toolActivity "concise".
// Collapsed: one line per call. pi puts a blank line above each self-drawn row
// (tool-execution.js:182), so the first call of a message draws the lines of all its calls.
// Expanded (Ctrl+O): each row draws its own card.
// Click: pi gives a click on any line of a run to the leader's row, which toggles only itself.
// So the lines map the clicked line to its call and flip it; a row is open when
// pi's expanded XOR its flip. shortcut: Ctrl+O then shows a clicked-open row closed.
import { extractIntent } from "./intent.ts";
import { type Activity, type Measure, type Status, callLabel, errorSummary, formatLine } from "./line.ts";

export type Line = Activity & { expanded?: boolean };

const BG: Record<Status, string> = { pending: "toolPendingBg", ok: "toolSuccessBg", error: "toolErrorBg" };

// shortcut: lines live for the whole process (a few short strings per call), prune them if sessions get huge.
export class CallStore {
	readonly invalidators = new Map<string, () => void>();
	#lines = new Map<string, Line>();
	#groups = new Map<string, string[]>();
	#run: string[] | undefined; // the open run: later calls join it until something visible comes
	#flipped = new Set<string>();

	flipped(id: string) { return this.#flipped.has(id); }
	flip(id: string) { if (!this.#flipped.delete(id)) this.#flipped.add(id); }

	/**
	 * Learn calls from any message, in order; returns the ids of a run that grew.
	 * pi draws a message's text above all its tool rows, so text starts a new run.
	 * shortcut: thinking counts as hidden (empty hidden label); with thinking shown its text sits between lines.
	 */
	ingest(message: any): string[] {
		if (message?.role === "toolResult") return [];
		if (message?.role !== "assistant") {
			this.#run = undefined;
			return [];
		}
		const calls = (message.content ?? []).filter((c: any) => c?.type === "toolCall");
		const visible = (message.content ?? []).some((c: any) => c?.type === "text" && c.text?.trim());
		if (!calls.length) {
			if (visible) this.#run = undefined;
			return [];
		}
		const run = this.#groups.get(calls[0].id) ?? (visible || !this.#run ? [] : this.#run);
		this.#run = run;
		const before = run.length;
		for (const c of calls) {
			this.#lines.set(c.id, { ...this.line(c.id), tool: c.name, time: message.timestamp });
			if (!run.includes(c.id)) run.push(c.id);
			this.#groups.set(c.id, run);
		}
		return run.length > before ? [...run] : [];
	}

	group(id: string) { return this.#groups.get(id); }
	line(id: string): Line { return this.#lines.get(id) ?? { tool: "", label: "", status: "pending" }; }

	/** Merge a patch; true when the line changed. */
	update(id: string, patch: Partial<Line>): boolean {
		const line = this.line(id);
		const next = { ...line, ...patch };
		const changed = (Object.keys(patch) as (keyof Line)[]).some((k) => line[k] !== next[k]);
		if (changed || !this.#lines.has(id)) this.#lines.set(id, next);
		return changed;
	}
}

type UI = Measure & {
	Text: new (text: string, x: number, y: number) => any;
	Container: new () => any;
	Box: new (paddingX: number, paddingY: number, bgFn: (text: string) => string) => any;
};

// Row data lives in pi's per-row state: renderer resolution may create a new wrapper per render.
const ROW = Symbol.for("omp.compactRow");
const rowOf = (c: any): { box?: any; call?: unknown; result?: unknown } => (c.state[ROW] ??= {});

const resultText = (result: any) =>
	(result?.content ?? []).filter((c: any) => c?.type === "text").map((c: any) => c.text).join("\n");

/** Wrap one tool's definition: one line per call when collapsed, a full card when expanded. */
export function compactRow(toolName: string, def: any, store: CallStore, ui: UI, useIntent: boolean): any {
	const statusOf = (c: any): Status => (c.isError ? "error" : c.isPartial ? "pending" : "ok");

	const shownOf = (ids: string[]) => ids.filter((m) => !store.line(m).expanded);
	const linesOf = (ids: string[], theme: any, pad: string) => ({
		render: (width: number) => shownOf(ids).map((m) => formatLine(store.line(m), theme, pad, width, ui)),
		handleMouse(event: any) {
			if (event.type !== "click" || event.button !== "left") return undefined;
			const id = shownOf(ids)[event.y];
			if (!id || store.line(id).status === "pending") return undefined;
			store.flip(id);
			store.invalidators.get(id)?.(); // its renderCall marks it expanded, which redraws the leader
			return { handled: true };
		},
		invalidate() {},
	});

	/** Record this call's line; a follower whose line changed redraws its leader. */
	const record = (id: string, patch: Partial<Line>) => {
		const group = store.group(id);
		if (store.update(id, patch) && group && group[0] !== id) store.invalidators.get(group[0])?.();
	};

	return {
		...def,
		renderShell: "self",
		renderCall(args: any, theme: any, c: any) {
			const id = c.toolCallId;
			const expanded = !!c.expanded !== store.flipped(id) ? true : undefined; // undefined = collapsed, same as a line never set
			// A partial pass (HTML export) must not reset a finished line.
			const done = c.isPartial ? {} : { status: statusOf(c), durationMs: c.durationMs };
			record(id, { tool: toolName, label: callLabel(args, useIntent), expanded, ...done });
			const row = rowOf(c);
			row.box = undefined;
			const group = store.group(id) ?? [id];
			const leader = group[0] === id;
			store.invalidators.set(id, c.invalidate);
			const pad = " ".repeat(c.outputPad ?? 0);
			const others = linesOf(group.filter((m) => m !== id), theme, pad);

			if (!expanded) return leader ? linesOf(group, theme, pad) : new ui.Container();

			const { intent, args: inner } = useIntent ? extractIntent(args) : { intent: undefined, args };
			row.box = def?.renderShell === "self"
				? new ui.Container()
				: new ui.Box(c.outputPad, 1, (t: string) => theme.bg(BG[statusOf(c)], t));
			if (intent) row.box.addChild(new ui.Text(theme.fg("accent", intent), 0, 0));
			row.call = def?.renderCall
				? def.renderCall(inner, theme, { ...c, args: inner, lastComponent: row.call })
				: new ui.Text(`${theme.fg("toolTitle", theme.bold(toolName))} ${theme.fg("muted", JSON.stringify(inner))}`, 0, 0);
			row.box.addChild(row.call);
			if (!leader || group.length === 1) return row.box;
			const both = new ui.Container(); // clicked leader: its card, then the lines of collapsed followers
			both.addChild(row.box);
			both.addChild(others);
			return both;
		},
		renderResult(result: any, options: any, theme: any, c: any) {
			if (c.isError) record(c.toolCallId, { error: errorSummary(resultText(result)) });
			const row = rowOf(c);
			if (!!(c.expanded || options?.expanded) === store.flipped(c.toolCallId)) {
				if (!options?.isPartial && c.state?.interval) {
					clearInterval(c.state.interval); // bash timer started while expanded
					c.state.interval = undefined;
				}
				return new ui.Container();
			}
			const inner = def?.renderResult
				? def.renderResult(result, options, theme, { ...c, lastComponent: row?.result })
				: new ui.Text(theme.fg("muted", resultText(result)), 0, 0);
			row.result = inner;
			if (!row.box) return inner; // HTML export: expanded result after a collapsed call pass
			row.box.addChild(inner);
			return new ui.Container();
		},
	};
}
