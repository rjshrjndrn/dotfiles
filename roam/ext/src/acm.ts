// acm: what a request shows of the history. The rules are in acm-view.ts. The store keeps every entry, for `acm_read`.
import type { Context } from "@earendil-works/pi-roam/v1";
import { type Extension, GenerationTask, type HookApi, hook, type ToolExecutionApi } from "@earendil-works/pi-roam/v1/worker";
import { defineTool } from "@earendil-works/pi-roam/v1/worker/harness";
import { border, fold, type Limits, type Message, type State, view } from "./acm-view.ts";
import { library, tell } from "./user.ts";

type Conversation = HookApi["conversationId"];
/** The most characters of 1 read. With its first line it is less than a result that is cut. */
const PAGE = 8900;
const AROUND = 200;

/** The places of `pattern`, each with the text around it on its line. */
function find(text: string, pattern: string) {
	let found = "";
	for (let at = text.indexOf(pattern); at !== -1; ) {
		const next = at + pattern.length;
		const line = text.indexOf("\n", next);
		const from = border(text, Math.max(at - AROUND, at === 0 ? 0 : text.lastIndexOf("\n", at - 1) + 1));
		const to = border(text, Math.min(next + AROUND, line === -1 ? text.length : line));
		const hit = `${from}: ${text.slice(from, to)}\n`;
		if (found.length + hit.length > PAGE) return `${found}[more: use a longer text]`;
		found += hit;
		at = text.indexOf(pattern, to);
	}
	return found.trimEnd() || `No "${pattern}" in the ${text.length} characters. It must be the plain text, not a regular expression.`;
}

/** An entry of this conversation only: a compaction keeps it, a branch that was left is not in it. */
async function entryOf(id: number, api: ToolExecutionApi, context: Context) {
	const query = { conversationId: api.conversationId, minEntryId: id, maxEntryId: id } as never;
	return (await api.commit((tx) => tx.scanEntries(query, 1), context)).items[0];
}

export function acm(name: string, limits?: Limits): Extension {
	const { cacheTools, cacheMinChars, previewChars } = limits ?? (library("extensions/acm.json") as Limits);
	const whole = Number.isInteger(cacheMinChars) && Number.isInteger(previewChars);
	if (!Array.isArray(cacheTools) || !whole || previewChars < 0 || previewChars >= cacheMinChars)
		throw new Error("acm.json needs the list cacheTools and the whole numbers previewChars < cacheMinChars");
	/** The state of each conversation. It comes from the entries, so a new worker makes it again. */
	const states = new Map<Conversation, State>();

	/** The state with the entries that are new since the last request. */
	async function stateNow(api: HookApi, context: Context) {
		const state = states.get(api.conversationId) ?? fold([]);
		states.set(api.conversationId, state);
		for (let more = true; more; ) {
			const page = await api.entries({ minEntryId: (state.last + 1) as never, order: "ascending" }, 500, undefined, context);
			fold(page.items as never, state);
			more = page.next !== undefined;
		}
		for (const [id, pin] of state.pins) pin.message ??= (await api.entry(id as never, context))?.model?.[0];
		return state;
	}

	const read = defineTool({
		name: "acm_read",
		description:
			"Read an old tool result of this conversation that you see only the start of, by the id in its last line. " +
			"Give `pattern` (plain text) for the places that have it, or `offset` and `limit` (characters).",
		direct: true,
		parameters: {
			type: "object",
			properties: {
				id: { type: "integer" },
				pattern: { type: "string", minLength: 1 },
				offset: { type: "integer", minimum: 0 },
				// 1 could be half of a character, so an empty part for ever.
				limit: { type: "integer", minimum: 2, maximum: PAGE },
			},
			required: ["id"],
		},
		execute: async (args: { id: number; pattern?: string; offset?: number; limit?: number }, api: ToolExecutionApi, context: Context) => {
			const { id, pattern, limit = PAGE } = args;
			const result = (await entryOf(id, api, context))?.model?.[0];
			if (result?.role !== "toolResult") return { isError: true, output: [{ type: "text", text: `This branch has no tool result ${id}.` }] };
			const text = result.content.map((part) => (part.type === "text" ? part.text : "")).join("");
			const from = border(text, args.offset ?? 0);
			const to = border(text, Math.min(from + limit, text.length));
			const range = () => `[characters ${from} to ${to} of ${text.length}]\n${text.slice(from, to)}`;
			return { output: [{ type: "text", text: pattern ? find(text, pattern) : range() }] };
		},
	} as never);

	const beforeRequest = async ({ messages }: { readonly messages: readonly Message[] }, api: HookApi, context: Context) => {
		try {
			// Without the tool, the model could not get the rest.
			const able = (await api.agent(context)).tools.some((tool) => tool.name === "acm_read");
			const rows = view(messages, await stateNow(api, context), able ? { cacheTools, cacheMinChars, previewChars } : undefined);
			return { messages: rows.map(({ message }) => message) };
		} catch (error) {
			states.delete(api.conversationId);
			return tell("acm", error) as undefined;
		}
	};
	return { name, tools: [read], hooks: [hook(GenerationTask, { beforeRequest })] };
}
