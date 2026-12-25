// todo: the step list of a conversation. It is the last good `todo` result on the branch; nothing else keeps it.
import type { Context } from "@earendil-works/pi-roam/v1";
import type { Extension, ToolExecutionApi } from "@earendil-works/pi-roam/v1/worker";
import { defineTool } from "@earendil-works/pi-roam/v1/worker/harness";
import type * as Todo from "../../../pi/.pi/agent/omp-lib/todo.ts";
import { library } from "./user.ts";

/** This and `parameters` are copies: omp-lib does not export them. A test compares them. */
export const DESCRIPTION = `Your step list for THIS session. Shown to the user above the input bar.
- init for work with 3+ steps or a list of user items: one task per user item, none left out.
- Never send todo alone: put it in the same message as your next real tool call, or in your plan reply.
- Mark a task done as soon as it is done. The first open task starts by itself.
- task = the exact task text (or an array of them), never a number.
- view gives the list again, for example after a summary of the conversation.
Examples: {"op":"init","list":[{"phase":"Investigate","items":["Read config"]},{"phase":"Fix","items":["Patch parser"]}]}  {"op":"init","items":["a","b"]}  {"op":"done","task":"Read config"}  {"op":"append","items":["Add test"]}`;
const text = { type: "string" };
const texts = { type: "array", items: text };
const phase = { type: "object", properties: { phase: text, items: texts }, required: ["phase", "items"] };
export const parameters = {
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

export function todo(name: string): Extension {
	const { apply, listText, rebuild } = library("omp-lib/todo.ts") as typeof Todo;

	/** The last good result on the branch. */
	async function listNow(api: ToolExecutionApi, context: Context): Promise<Todo.Phase[]> {
		let cursor: object | undefined;
		do {
			const query = { conversationId: api.conversationId };
			const page = await api.commit((tx) => tx.scanEntries(query, 100, cursor as never), context);
			// The newest entry is the first of a page; `rebuild` reads from the end.
			const messages = page.items.toReversed().flatMap(({ model }) => model ?? []);
			const phases = rebuild(messages.map((message) => ({ type: "message", message })));
			if (phases.length > 0) return phases;
			cursor = page.next;
		} while (cursor !== undefined);
		return [];
	}

	const tool = defineTool({
		name: "todo",
		description: DESCRIPTION,
		direct: true,
		callers: ["model"],
		// No screen shows the list of a subagent.
		scope: "main",
		// A call reads the results of the calls before it, also in 1 message.
		executionMode: "sequential",
		parameters,
		execute: async (params: Todo.Params, api: ToolExecutionApi, context: Context) => {
			const before = await listNow(api, context);
			const result = apply(before, params);
			const phases = "error" in result ? before : result.phases;
			const list = listText(phases);
			const output = [{ type: "text" as const, text: "error" in result ? `Error: ${result.error}\n\n${list}` : list }];
			return { output, details: { op: params.op, phases }, isError: "error" in result };
		},
	} as never);
	return { name, tools: [tool] };
}
