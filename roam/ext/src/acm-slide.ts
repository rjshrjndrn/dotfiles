// acm_slide: the old part of a conversation leaves the context. Roam places the entry after the round, or drops it if a newer cut came first.
import type { Context } from "@earendil-works/pi-roam/v1";
import type { ConversationHandle, ToolExecutionApi } from "@earendil-works/pi-roam/v1/worker";
import { defineTool } from "@earendil-works/pi-roam/v1/worker/harness";
import { missing } from "./acm-prune.ts";
import { type Entry, isQuestion, KIND, lineOf, REQUESTED } from "./acm-view.ts";
import { library } from "./user.ts";

type Keep = { keepMinutes?: number; keepMessages?: number };
const isAnswer = ({ kind }: Entry) => kind === "pi.assistant";

/** Where a round starts, from the present head. */
function startsOf(history: readonly Entry[]) {
	const present = history.findLast(({ head }) => head !== undefined)?.head ?? 0;
	return history.filter((entry) => entry.id >= present && (isQuestion(entry) || isAnswer(entry)));
}

/** The new first entry of the context: the oldest start of a round in both windows. Nothing, if no entry before it would leave. */
export function cutOf(history: readonly Entry[], now: number, { keepMinutes = 30, keepMessages = 10 }: Keep) {
	const starts = startsOf(history);
	const turn = starts.filter(isQuestion).at(-keepMessages)?.id ?? 0;
	const since = now - keepMinutes * 60_000;
	const recent = starts.find(({ id, model }) => id >= turn && (model?.[0]?.timestamp ?? 0) >= since);
	// The round in flight stays: its calls have no results yet.
	const cut = Math.min(recent?.id ?? Infinity, starts.findLast(isAnswer)?.id ?? 0);
	return cut > (starts[0]?.id ?? Infinity) ? cut : undefined;
}

/** The result without a cut. It gives a number only if that number gives a cut: half the time since the oldest round. */
export function nothingOf(history: readonly Entry[], now: number) {
	const age = now - (startsOf(history)[0]?.model?.[0]?.timestamp ?? now);
	const keepMinutes = Math.max(1, Math.round(age / 120_000));
	const hint = cutOf(history, now, { keepMinutes }) ? ` acm_slide({"keepMinutes":${keepMinutes}}) removes the rounds older than ${keepMinutes} min.` : "";
	return `[acm] Nothing to slide with these numbers.${hint}`;
}

/** What the model sees in place of the entries before `head`: the newest 30 questions, the newest 20 files, and how many there are. */
export function noteOf(history: readonly Entry[], head: number, pathsOf: (args: object) => string[]) {
	const gone = history.filter(({ id }) => id < head);
	const turns = gone.filter(isQuestion).map(({ id, model }) => `${id} ${JSON.stringify(lineOf(model[0], 100))}`);
	const parts = gone.flatMap(({ model }) => (model?.[0]?.role === "assistant" ? model[0].content : []));
	const files = [...new Set(parts.flatMap((part) => (part.type === "toolCall" ? pathsOf(part.arguments) : [])))];
	const list = (name: string, all: string[], most: number, between: string) => (all.length > 0 ? `\n${name}: ${all.slice(-most).join(between)} (${all.length})` : "");
	return `[acm slide] The entries before ${head} left the context. acm_recall finds them.${list("User turns", turns, 30, " | ")}${list("Files", files, 20, ", ")}`;
}

/** All entries of this branch, the oldest first, as 1 read: no entry can come between 2 pages. */
export const historyOf = (api: ToolExecutionApi, context: Context) =>
	api.commit(async (tx) => {
		const all: Entry[] = [];
		for (let page = await tx.scanEntries({ conversationId: api.conversationId, order: "ascending" }, 500); ; ) {
			all.push(...(page.items as readonly Entry[]));
			if (page.next === undefined) return all;
			page = await tx.scanEntries({ conversationId: api.conversationId, order: "ascending" }, 500, page.next);
		}
	}, context);

export const slide = () =>
	defineTool({
		name: "acm_slide",
		description:
			"Remove the old part of this conversation from the context after this round. Your pins and the newest questions of the user stay: 5 at most, 8000 characters together, the newest one always. " +
			"Keeps the rounds that are in both windows: the last 30 minutes and the last 10 questions of the user. Smaller numbers remove more.",
		direct: true,
		callers: ["model"],
		executionMode: "sequential",
		parameters: { type: "object", properties: { keepMessages: { type: "integer", minimum: 1 }, keepMinutes: { type: "number", minimum: 0 } } },
		execute: async (keep: Keep, api: ToolExecutionApi, context: Context) => {
			const { extractToolCallPaths } = library("acm-lib/config.ts") as { extractToolCallPaths: (args: object) => string[] };
			const say = (text: string, isError = false) => ({ isError, output: [{ type: "text", text }] });
			const conversation = (await api.conversation(api.conversationId, context)) as ConversationHandle;
			const history = await historyOf(api, context);
			const first = missing(history);
			if (first) return say(`[acm] Slide refused. Call ${first} first.`, true);
			const head = cutOf(history, api.now(), keep);
			if (head === undefined) return say(nothingOf(history, api.now()));
			const model = [{ role: "user", content: [{ type: "text", text: noteOf(history, head, extractToolCallPaths) }], timestamp: api.now() }];
			// As in pi, the old results that stay become stubs, but not those of the newest question.
			const data = { call: api.callId, clearBefore: Math.max(head, history.findLast(isQuestion)?.id ?? 0) };
			await conversation.submit({ type: "write", entry: { kind: `${KIND}slide`, head, model, data } as never }, context);
			// Roam places the entry later, or never: do not say that it is done.
			return say(`${REQUESTED}: the entries before ${head} leave the context after this round.`);
		},
	} as never);
