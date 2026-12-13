/** OMP module: the todo tool and its widget above the input bar. The list logic is in todo.ts. */
import { StringEnum } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { apply, isClosed, listText, type Measure, type Params, type Phase, rebuild, renderTodo } from "./todo.ts";

const DESCRIPTION = `Your step list for THIS session (not dolly, which holds tasks across sessions). Shown to the user above the input bar.
- init for work with 3+ steps or a list of user items: one task per user item, none left out.
- Never send todo alone: put it in the same message as your next real tool call.
- Mark a task done as soon as it is done. The first open task starts by itself.
- task = the exact task text (or an array of them), never a number.
Examples: {"op":"init","list":[{"phase":"Investigate","items":["Read config"]},{"phase":"Fix","items":["Patch parser"]}]}  {"op":"init","items":["a","b"]}  {"op":"done","task":"Read config"}  {"op":"append","items":["Add test"]}`;

/** OMP module: the todo tool and its widget. measure comes from pi-tui (kept out so the tests need no terminal). */
export function todoModule(pi: ExtensionAPI, measure: Measure, env: Record<string, string | undefined> = process.env) {
	if (env.PI_SUBAGENT) return; // a child's list would show nowhere
	let phases: Phase[] = [];
	let hidden = false;
	// Dropped on each session_start: a captured tui belongs to the old session.
	let tui: { requestRender(): void } | undefined;
	const redraw = () => tui?.requestRender();
	const allClosed = () => phases.flatMap((p) => p.tasks).every(isClosed);
	const rebuildFrom = (ctx: any) => {
		phases = rebuild(ctx.sessionManager.getBranch());
		hidden = allClosed();
		redraw();
	};

	pi.on("session_start", (_e, ctx) => {
		tui = undefined;
		if (ctx.hasUI) ctx.ui.setWidget("todo", (t: any, theme: any) => {
			tui = t;
			return { render: (width: number) => (hidden ? [] : renderTodo(phases, width, theme, measure)), invalidate() {} };
		});
		rebuildFrom(ctx);
	});
	pi.on("session_tree", (_e, ctx) => rebuildFrom(ctx));
	pi.on("input", () => {
		if (allClosed() && !hidden) {
			hidden = true;
			redraw();
		}
	});
	pi.registerCommand("todo", {
		description: "Show or hide the todo list",
		handler: async (_args, ctx) => {
			hidden = !hidden;
			redraw();
			ctx.ui.notify(hidden ? "Todo list hidden" : "Todo list shown", "info");
		},
	});
	pi.registerTool({
		name: "todo",
		label: "Todo",
		description: DESCRIPTION,
		parameters: Type.Object({
			op: StringEnum(["init", "done", "drop", "append", "view"] as const),
			list: Type.Optional(Type.Array(Type.Object({ phase: Type.String(), items: Type.Array(Type.String()) }), { description: "phases for init" })),
			items: Type.Optional(Type.Array(Type.String(), { description: "tasks for a flat init, or for append" })),
			task: Type.Optional(Type.Union([Type.String(), Type.Array(Type.String())], { description: "exact task text for done/drop" })),
			phase: Type.Optional(Type.String({ description: "phase for append (default: the last phase)" })),
		}),
		// No await before the state change: parallel calls in one message apply in source order.
		async execute(_id, params) {
			const r = apply(phases, params as Params);
			if ("error" in r) {
				return { content: [{ type: "text", text: `Error: ${r.error}\n\n${listText(phases)}` }], details: { op: params.op, phases }, isError: true };
			}
			if (params.op !== "view") {
				phases = r.phases;
				hidden = false;
				redraw();
			}
			return { content: [{ type: "text", text: listText(r.phases) }], details: { op: params.op, phases: r.phases } };
		},
	});
}
