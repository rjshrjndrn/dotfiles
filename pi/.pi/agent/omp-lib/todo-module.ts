/** OMP module: the todo tool and its widget above the input bar. The list logic is in todo.ts. */
import { StringEnum } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { apply, asksUser, isClosed, listText, type Measure, type Params, type Phase, rebuild, reminderText, renderTodo } from "./todo.ts";

const REMINDERS_MAX = 3; // per user prompt, as OMP todo.remindersMax

// When to start a list. A prompt section, because SYSTEM.md drops pi's tool guidelines (Fable F1).
const WHEN = [
	'- Approved plan ("go"): init todo with the plan subtasks, in the same message as the first change.',
	"- New subject with a list of user items: init again; init replaces the old list.",
	"- No todo for questions, triage, or one-step work.",
].join("\n");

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
	let expanded = false; // a click on the widget or /todo expand; a new or auto-hidden list starts collapsed
	// Reminders: count per user prompt; progress = tool work since the prompt or the last reminder (Fable F2).
	let reminders = 0;
	let progress = false;
	// Dropped on each session_start: a captured tui belongs to the old session.
	let tui: { requestRender(): void; terminal?: { rows: number } } | undefined;
	const redraw = () => tui?.requestRender();
	const allClosed = () => phases.flatMap((p) => p.tasks).every(isClosed);
	const rebuildFrom = (ctx: any) => {
		phases = rebuild(ctx.sessionManager.getBranch());
		hidden = allClosed();
		expanded = false;
		redraw();
	};

	pi.on("session_start", (_e, ctx) => {
		tui = undefined;
		if (ctx.hasUI) ctx.ui.setWidget("todo", (t: any, theme: any) => {
			tui = t;
			const maxRows = () => Math.max(4, Math.floor((t.terminal?.rows ?? 40) / 2)); // Fable F1: the chat keeps half
			return {
				render: (width: number) => (hidden ? [] : renderTodo(phases, width, theme, measure, { expanded, maxRows: maxRows() })),
				// Only a left click: press, drag and wheel stay with pi for text selection and scrolling.
				handleMouse: (e: any) => {
					if (hidden || e.type !== "click" || e.button !== "left") return undefined;
					expanded = !expanded;
					return { handled: true };
				},
				invalidate() {},
			};
		});
		rebuildFrom(ctx);
	});
	pi.on("session_tree", (_e, ctx) => rebuildFrom(ctx));
	pi.on("before_agent_start", (event: any) => {
		if (event.systemPromptOptions?.sections) event.systemPromptOptions.sections.todo = WHEN;
	});
	pi.on("input", (event: any) => {
		if (event.source !== "extension") {
			reminders = 0;
			progress = false;
		}
		if (allClosed() && !hidden) {
			hidden = true;
			expanded = false;
			redraw();
		}
	});
	pi.on("turn_end", (event: any) => {
		if (event.toolResults.length) progress = true;
	});
	pi.on("agent_before_settle", (event: any, ctx: any) => {
		if (event.outcome !== "completed" || !progress || reminders >= REMINDERS_MAX || allClosed()) return;
		const last = [...event.context.contextMessages].reverse().find((m: any) => m.role === "assistant");
		const text = (last?.content ?? []).filter((c: any) => c.type === "text").map((c: any) => c.text).join("\n");
		if (asksUser(text)) return;
		reminders++;
		progress = false;
		const open = phases.flatMap((p) => p.tasks).filter((t) => !isClosed(t)).length;
		if (ctx.hasUI) ctx.ui.notify(`Todo reminder ${reminders}/${REMINDERS_MAX}: ${open} open`, "info");
		const content = reminderText(phases, reminders, REMINDERS_MAX);
		return { entries: [...event.entries, { type: "custom_message", customType: "todo-reminder", content, display: false }], continue: true };
	});
	pi.registerCommand("todo", {
		description: "Show or hide the todo list; /todo expand shows all tasks (or click the list)",
		handler: async (args, ctx) => {
			if (args.trim() === "expand") {
				expanded = !expanded;
				hidden = false;
				redraw();
				ctx.ui.notify(expanded ? "Todo list expanded" : "Todo list collapsed", "info");
				return;
			}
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
				if (params.op === "init") expanded = false;
				redraw();
			}
			return { content: [{ type: "text", text: listText(r.phases) }], details: { op: params.op, phases: r.phases } };
		},
	});
}
