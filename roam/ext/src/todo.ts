// todo: the step list of a conversation. It is the last good `todo` result on the branch; nothing else keeps it.
import type { Context } from "@earendil-works/pi-roam/v1";
import type { Extension, ToolExecutionApi } from "@earendil-works/pi-roam/v1/worker";
import { defineTool } from "@earendil-works/pi-roam/v1/worker/harness";
import type * as Todo from "../../../pi/.pi/agent/omp-lib/todo.ts";
import { library, safe } from "./user.ts";

const DESCRIPTION = `Your step list for THIS session. Shown to the user above the input bar.
- init for work with 3+ steps or a list of user items: one task per user item, none left out.
- Never send todo alone: put it in the same message as your next real tool call, or in your plan reply.
- Mark a task done as soon as it is done. The first open task starts by itself.
- task = the exact task text (or an array of them), never a number.
- view gives the list again, for example after a summary of the conversation.
Examples: {"op":"init","list":[{"phase":"Investigate","items":["Read config"]},{"phase":"Fix","items":["Patch parser"]}]}  {"op":"init","items":["a","b"]}  {"op":"done","task":"Read config"}  {"op":"append","items":["Add test"]}`;
const text = { type: "string" };
const texts = { type: "array", items: text };
const phase = { type: "object", properties: { phase: text, items: texts }, required: ["phase", "items"] };
const parameters = {
	type: "object",
	properties: {
		op: { type: "string", enum: ["init", "done", "drop", "append", "view"] },
		list: { type: "array", items: phase, description: "phases for init" },
		items: { ...texts, description: "tasks for a flat init, or for append" },
		task: { anyOf: [text, texts], description: "exact task text for done/drop" },
		phase: { ...text, description: "phase for append (default: the last phase)" },
	},
	required: ["op"],
};

/** The messages of the branch, the newest first. */
async function* newestFirst(api: ToolExecutionApi, context: Context) {
	let cursor: object | undefined;
	do {
		const query = { conversationId: api.conversationId };
		const page = await api.commit((tx) => tx.scanEntries(query, 100, cursor as never), context);
		for (const entry of page.items) yield* [...(entry.model ?? [])].reverse();
		cursor = page.next;
	} while (cursor !== undefined);
}

export function todo(name: string): Extension {
	const { apply, listText, rebuild } = library("omp-lib/todo.ts") as typeof Todo;

	/** The list before this call: the last result before its message, then the earlier calls of the message. */
	async function listBefore(api: ToolExecutionApi, context: Context) {
		const results = new Map<string, unknown>();
		let earlier: Todo.Params[] | undefined;
		for await (const message of newestFirst(api, context)) {
			if (message.role === "toolResult") results.set(message.toolCallId, message);
			if (message.role !== "assistant") continue;
			const calls = message.content.filter((part) => part.type === "toolCall" && part.name === "todo") as { id: string; arguments: unknown }[];
			if (earlier === undefined) {
				// The newest answer is the one with this call.
				earlier = calls.slice(0, calls.findIndex(({ id }) => id === api.callId)).map((call) => call.arguments as Todo.Params);
				continue;
			}
			// By the order of the calls: results come in the order in which the calls end.
			const phases = rebuild(calls.map(({ id }) => ({ type: "message", message: results.get(id) })));
			if (phases.length > 0) return replay(phases, earlier);
		}
		return replay([], earlier ?? []);
	}
	const replay = (phases: Todo.Phase[], calls: Todo.Params[]) =>
		calls.reduce((list, call) => {
			const next = safe("todo", () => apply(list, call), { error: "" });
			return "error" in next ? list : next.phases;
		}, phases);

	const tool = defineTool({
		name: "todo",
		description: DESCRIPTION,
		direct: true,
		callers: ["model"],
		replay: "safe",
		parameters,
		execute: async (params: Todo.Params, api: ToolExecutionApi, context: Context) => {
			const before = await listBefore(api, context);
			const result = apply(before, params);
			const phases = "error" in result ? before : result.phases;
			const list = listText(phases);
			const output = [{ type: "text" as const, text: "error" in result ? `Error: ${result.error}\n\n${list}` : list }];
			return { output, details: { op: params.op, phases }, isError: "error" in result };
		},
	} as never);
	return { name, tools: [tool] };
}
