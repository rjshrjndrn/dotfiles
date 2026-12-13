// OMP read group: port of oh-my-pi ReadGroup (coding-agent/src/ui/transcript/read-group.tsx).
// Consecutive `read` calls in one assistant message draw as one tree row.

export type Status = "pending" | "ok" | "error";
const BG: Record<Status, string> = { pending: "toolPendingBg", ok: "toolSuccessBg", error: "toolErrorBg" };
const GLYPH: Record<Status, [string, string]> = { pending: ["muted", "…"], ok: ["success", "✓"], error: ["error", "✗"] };

/** Map each read id to its run: 2+ consecutive reads; other tools or visible text end a run. */
export function readGroups(content: any[] | undefined): Map<string, string[]> {
	const out = new Map<string, string[]>();
	let run: string[] = [];
	const close = () => {
		if (run.length > 1) for (const id of run) out.set(id, run);
		run = [];
	};
	for (const c of content ?? []) {
		if (c?.type === "toolCall") c.name === "read" ? run.push(c.id) : close();
		else if (String(c?.text ?? c?.thinking ?? "").trim()) close();
	}
	close();
	return out;
}

/** `path`, `path:10-19` or `path:5`, as pi's read row shows it. */
export function readTarget(args: any): string {
	const path = typeof args?.path === "string" ? args.path : "";
	if (args?.offset === undefined && args?.limit === undefined) return path;
	const start = args.offset ?? 1;
	return `${path}:${args.limit ? `${start}-${start + args.limit - 1}` : start}`;
}

// shortcut: maps grow for the whole process (ids are tiny), clear them if sessions get huge.
export class ReadGroupStore {
	readonly invalidators = new Map<string, () => void>();
	#groups = new Map<string, string[]>();
	#args = new Map<string, unknown>();
	#status = new Map<string, Status>();

	/** Learn groups from an assistant message; returns ids whose group changed. */
	ingest(content: any[] | undefined): string[] {
		for (const c of content ?? []) if (c?.type === "toolCall" && c.name === "read") this.#args.set(c.id, c.arguments);
		const changed: string[] = [];
		for (const [id, group] of readGroups(content)) {
			if (this.#groups.get(id)?.join() !== group.join()) changed.push(id);
			this.#groups.set(id, group);
		}
		return changed;
	}

	group(id: string) { return this.#groups.get(id); }
	args(id: string) { return this.#args.get(id); }
	status(id: string): Status { return this.#status.get(id) ?? "pending"; }

	/** Record a member's status; returns its leader when the change needs a redraw. */
	setStatus(id: string, status: Status): string | undefined {
		const group = this.#groups.get(id);
		if (!group || this.#status.get(id) === status) return undefined;
		this.#status.set(id, status);
		return group[0];
	}
}

type UI = {
	Text: new (text: string, x: number, y: number) => any;
	Container: new () => any;
	Box: new (paddingX: number, paddingY: number, bgFn: (text: string) => string) => any;
};

/** Read renderer: leader draws the group tree, followers hide unless failed or expanded, singles draw as usual. */
export function groupedRead(def: any, store: ReadGroupStore, ui: UI): any {
	const rows = new WeakMap<object, { box?: any; showResult: boolean; call?: unknown; result?: unknown }>();
	const statusOf = (c: any): Status => (c.isError ? "error" : c.isPartial ? "pending" : "ok");

	return {
		...def,
		renderShell: "self", // one shell per tool name, so singles must draw their own box too
		renderCall(args: any, theme: any, c: any) {
			const id = c.toolCallId;
			const group = store.group(id);
			store.invalidators.set(id, c.invalidate); // rescans redraw every read row
			const row = rows.get(c.state) ?? { showResult: true };
			rows.set(c.state, row);
			const box = (status: Status) => new ui.Box(c.outputPad, 1, (t: string) => theme.bg(BG[status], t));

			if (group && id === group[0]) {
				store.setStatus(id, statusOf(c));
				const statuses = group.map((m) => store.status(m));
				const tone = statuses.includes("pending") ? "pending" : statuses.includes("error") ? "error" : "ok";
				const lines = group.map((m, i) => {
					const [color, glyph] = GLYPH[statuses[i]];
					const branch = theme.fg("muted", i < group.length - 1 ? "├─ " : "└─ ");
					return `${branch}${theme.fg("accent", readTarget(store.args(m)))} ${theme.fg(color, glyph)}`;
				});
				row.box = box(tone);
				row.box.addChild(new ui.Text([`${theme.fg("toolTitle", theme.bold("read"))}${theme.fg("muted", ` (${group.length})`)}`, ...lines].join("\n"), 0, 0));
				row.showResult = c.expanded || c.isError;
				return row.box;
			}
			if (group) {
				const leader = store.setStatus(id, statusOf(c));
				if (leader) store.invalidators.get(leader)?.();
				if (!c.isError && !c.expanded) {
					row.box = undefined;
					return new ui.Container();
				}
			}
			row.box = box(statusOf(c));
			row.call = def.renderCall?.(args, theme, { ...c, lastComponent: row.call });
			if (row.call) row.box.addChild(row.call);
			row.showResult = true;
			return row.box;
		},
		renderResult(result: any, options: any, theme: any, c: any) {
			const row = rows.get(c.state);
			if (row?.box && row.showResult) {
				row.result = def.renderResult?.(result, options, theme, { ...c, lastComponent: row.result });
				if (row.result) row.box.addChild(row.result);
			}
			return new ui.Container();
		},
	};
}
