// acm: what a request shows of the history. The rules are in acm-view.ts. The store keeps every entry, for `acm_recall`.
import type { Context } from "@earendil-works/pi-roam/v1";
import { type AssistantMessage, type ConversationHandle, type Extension, GenerationTask, type HookApi, hook, type ToolExecutionApi } from "@earendil-works/pi-roam/v1/worker";
import { defineTool } from "@earendil-works/pi-roam/v1/worker/harness";
import { forCopy } from "./acm-copy.ts";
import type { notes } from "./acm-notes.ts";
import { askKey } from "./acm-prune.ts";
import { entryOf, type recall } from "./acm-recall.ts";
import { historyOf, slide } from "./acm-slide.ts";
import { ASK, type Choice, faulty, fold, KIND, type Limits, mapText, type Message, type Row, type State, toClear, view } from "./acm-view.ts";
import type { opener } from "./sec.ts";
import { library, tell } from "./user.ts";

type Conversation = HookApi["conversationId"];

export function acm(name: string, search: ReturnType<typeof recall>, limits?: Limits, project?: ReturnType<typeof notes>, open?: ReturnType<typeof opener>): Extension & { forCopy: typeof forCopy } {
	const config = limits ?? (library("extensions/acm.json") as Limits);
	const { cacheTools, cacheMinChars, previewChars, ephemeralTools = [], clearMinChars = 0, autoPrunePercent = 40 } = config;
	const whole = [cacheMinChars, previewChars, clearMinChars].every(Number.isInteger);
	if (!Array.isArray(cacheTools) || !Array.isArray(ephemeralTools) || !whole || clearMinChars < 0 || previewChars < 0 || previewChars >= cacheMinChars || !(typeof autoPrunePercent === "number" && autoPrunePercent >= 0 && autoPrunePercent <= 100))
		throw new Error("acm.json needs the list cacheTools and the whole numbers previewChars < cacheMinChars. It can have the list ephemeralTools, the whole number clearMinChars and autoPrunePercent from 0 to 100");
	/** The state of each conversation. It comes from the entries, so a new worker makes it again. */
	const states = new Map<Conversation, State>();
	/** The last request of each conversation. */
	const shown = new Map<Conversation, readonly Row[]>();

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

	async function write(kind: string, data: object, api: ToolExecutionApi, context: Context) {
		const conversation = (await api.conversation(api.conversationId, context)) as ConversationHandle;
		await conversation.submit({ type: "write", entry: { kind: `${KIND}${kind}`, data } as never }, context);
	}

	async function windowOf(api: Pick<HookApi, "agent" | "models">, context: Context) {
		const { model } = await api.agent(context);
		return model && api.models.getModel(model.provider, model.modelId)?.contextWindow;
	}

	const map = defineTool({
		name: "acm_map",
		description: "Show the size of the context, and 1 line for each message that you see: its id, role or tool, `pin`, and its start.",
		direct: true,
		// From a script, the call has the name of the script: a stub or a check of the call would miss it.
		callers: ["model"],
		parameters: { type: "object", properties: {} },
		execute: async (_args: object, api: ToolExecutionApi, context: Context) => {
			const rows = shown.get(api.conversationId);
			if (!rows) return { isError: true, output: [{ type: "text", text: "[acm] No map: acm did not make the last request." }] };
			const window = await windowOf(api, context);
			const { slide, cut } = states.get(api.conversationId) ?? {};
			return { output: [{ type: "text", text: mapText(rows, window, slide, cut) }] };
		},
	} as never);

	const pin = defineTool({
		name: "acm_pin",
		description: "Pin messages by the ids of acm_map: you see them also after their part of the conversation leaves the context. Or unpin them.",
		direct: true,
		callers: ["model"],
		// A slide in the same message comes after the pin.
		executionMode: "sequential",
		parameters: {
			type: "object",
			properties: { ids: { type: "array", items: { type: "integer", minimum: 1 }, minItems: 1 }, action: { type: "string", enum: ["pin", "unpin"] } },
			required: ["ids", "action"],
		},
		execute: async ({ ids, action }: { ids: number[]; action: "pin" | "unpin" }, api: ToolExecutionApi, context: Context) => {
			const add: { id: number; at: number }[] = [];
			const unknown: number[] = [];
			for (const id of new Set(ids)) {
				const at = (await entryOf(id, api, context))?.model?.[0]?.timestamp;
				if (at === undefined) unknown.push(id);
				else add.push({ id, at });
			}
			const good = add.map(({ id }) => id);
			if (good.length > 0) {
				const data: { add: typeof add } | { del: number[] } = action === "pin" ? { add } : { del: good };
				await write("pin", data, api, context);
			}
			const done = good.length > 0 ? ` ${action === "pin" ? "Pinned" : "Unpinned"}: ${good.join(", ")}.` : "";
			const missing = unknown.length > 0 ? ` No message on this branch: ${unknown.join(", ")}.` : "";
			return { isError: good.length === 0, output: [{ type: "text", text: `[acm]${done}${missing}` }] };
		},
	} as never);

	const clear = defineTool({
		name: "acm_clear",
		description:
			"Replace messages in the context with 1 line and the call that reads them. Without arguments: all large tool results. " +
			"`messages`: old messages of the user and of you in their place. Your pins, the last question and each `[carried:…]` message stay, and each text that is shorter than its line.",
		parameters: {
			type: "object",
			properties: {
				ids: { type: "array", items: { type: "integer", minimum: 1 }, minItems: 1 },
				olderThanMinutes: { type: "number", minimum: 0 },
				minChars: { type: "integer", minimum: 0 },
				messages: { type: "boolean" },
			},
		},
		execute: async (choice: Choice, api: ToolExecutionApi, context: Context) => {
			const { ids, left } = toClear(await historyOf(api, context), choice, api.now(), config.clearMinChars);
			if (ids.length > 0) await write("clear", { ids }, api, context);
			const whole = left.length > 0 ? ` Left as they were: ${left.join(", ")}.` : "";
			return { output: [{ type: "text", text: `[acm] Cleared: ${ids.length}.${whole}` }] };
		},
	} as never);

	function fault(error: unknown, api: HookApi) {
		for (const known of [states, shown]) known.delete(api.conversationId);
		tell("acm", error);
	}

	/** A hook that runs `ask` if the main conversation needs a prune after this answer. */
	const ifFull = <T>(ask: (key: number, session: Awaited<ReturnType<NonNullable<typeof open>>>, context: Context) => T) => async (answer: AssistantMessage, api: HookApi, context: Context) => {
		try {
			const session = await open?.(context);
			if (session?.main !== api.conversationId) return undefined;
			const key = askKey(await stateNow(api, context), answer.usage.totalTokens, await windowOf(api, context), autoPrunePercent);
			return key === undefined ? undefined : await ask(key, session, context);
		} catch (error) {
			fault(error, api);
		}
	};
	const steer = ifFull(async (key, { durable, main }, context) => {
		const conversation = await durable.conversation(main, context);
		// The hook can run again after a crash: the id makes it 1 ask.
		await conversation?.submit({ type: "input", content: ASK, whenBusy: "steer", whenIdle: "reject", requestId: `prune-${key}`, entry: { kind: `${KIND}ask`, data: { key } } } as never, context);
	});
	const afterResponse = async (answer: AssistantMessage, api: HookApi, context: Context) => {
		if (answer.stopReason === "toolUse" && answer.content.some(({ type }) => type === "toolCall")) await steer(answer, api, context);
	};
	// Also after a Stop took the steer away: Roam knows its id and takes no second one.
	const onYield = ifFull(() => ({ kind: "continue" as const, continue: ASK }));

	const beforeRequest = async ({ messages }: { readonly messages: readonly Message[] }, api: HookApi, context: Context) => {
		try {
			// Without the tool, the model could not get the rest.
			const able = (await api.agent(context)).tools.some((tool) => tool.name === search.name);
			const state = await stateNow(api, context);
			if (able && project && state.briefing === undefined) {
				await project.freeze(api, context);
				await stateNow(api, context);
			}
			const rows = view(messages, state, able ? config : undefined);
			shown.set(api.conversationId, rows);
			return { messages: rows.map(({ message }) => message) };
		} catch (error) {
			fault(error, api);
			return { messages: faulty(messages, error) };
		}
	};
	// `roam/tree` finds `forCopy` here: a plugin cannot import a file of another one.
	return { name, forCopy, tools: [search, map, pin, clear, slide(), ...(project?.tools ?? [])], hooks: [hook(GenerationTask, { beforeRequest, afterResponse, onYield })] };
}
