// The summary of the branch that a move leaves: 1 model call, then 1 entry on the new branch. model/Summary.tla has the
// rules and the reasons for them. The words for the model are those of pi (core/compaction/branch-summarization.js).
import type { Context } from "@earendil-works/pi-roam/v1";
import {
	type ConversationId,
	contentText,
	defineExtension,
	defineTask,
	type EntryId,
	type Harness,
	LiveDoc,
	type Message,
	recordUsage,
	retryAssistantCall,
	type TaskRuntime,
	type Tx,
	type Usage,
} from "@earendil-works/pi-roam/v1/worker";
import { SUMMARY } from "./contract.ts";
import { treePlugin } from "./plugin.ts";

/** A call that hangs must end: the person waits for a summary or a reason. */
const LIMIT_MS = 120_000;
/** What pi keeps free for the prompt and the answer, in tokens. */
const RESERVE = 16_384;
const CHARS_PER_TOKEN = 4;
const RESULT_CHARS = 2000;

const SYSTEM = `You are a context summarization assistant. Your task is to read a conversation between a user and an AI assistant, then produce a structured summary following the exact format specified.

Do NOT continue the conversation. Do NOT respond to any questions in the conversation. ONLY output the structured summary.`;
const PROMPT = `Create a structured summary of this conversation branch for context when returning later.

Use this EXACT format:

## Goal
[What was the user trying to accomplish in this branch?]

## Constraints & Preferences
- [Any constraints, preferences, or requirements mentioned]
- [Or "(none)" if none were mentioned]

## Progress
### Done
- [x] [Completed tasks/changes]

### In Progress
- [ ] [Work that was started but not finished]

### Blocked
- [Issues preventing progress, if any]

## Key Decisions
- **[Decision]**: [Brief rationale]

## Next Steps
1. [What should happen next to continue this work]

Keep each section concise. Preserve exact file paths, function names, and error messages.`;
const PREAMBLE = `The user explored a different conversation branch before returning here.
Summary of that exploration:

`;
/** The text comes from a model. A closing tag in it would put its next words outside the summary, as words of the user. */
const forModel = (summary: string) =>
	`The following is a summary of a branch that this conversation came back from:\n\n<summary>\n${summary.replace(/<(?=[\s/\p{Cf}]*summary\b)/giu, "&lt;")}</summary>`;

/** The question after a move. `leaf`: the end of the branch that it left, `from`. `at`: the end of the new one, `to`. */
export type Question = {
	readonly id: string;
	readonly from: ConversationId;
	readonly leaf: EntryId | undefined;
	readonly to: ConversationId;
	readonly at: EntryId | undefined;
	/** The active branch now. */
	readonly main: () => ConversationId | undefined;
};
export type End = { done: boolean; why?: string };
type Made = { summary?: string; why?: string; usage?: Usage; model?: string };
type Runtime = TaskRuntime<{ id: string }, { phase: "call" }, End, object>;

const refused = (why: string): End => ({ done: false, why });
const UNKNOWN = refused("Roam has no result of the call");

/** A message as text, so that the model does not go on with the conversation. */
function textOf(message: Message): string[] {
	if (message.role === "user") return [`[User]: ${contentText(message.content)}`];
	if (message.role === "toolResult") {
		const text = contentText(message.content);
		const more = text.length - RESULT_CHARS;
		return [`[Tool result]: ${more > 0 ? `${text.slice(0, RESULT_CHARS)}\n\n[... ${more} more characters truncated]` : text}`];
	}
	if (message.role !== "assistant") return [];
	const text = contentText(message.content);
	const calls = message.content.flatMap((part) => {
		if (part.type !== "toolCall") return [];
		const args = Object.entries(part.arguments).map(([key, value]) => `${key}=${JSON.stringify(value)}`);
		return [`${part.name}(${args.join(", ")})`];
	});
	return [...(text ? [`[Assistant]: ${text}`] : []), ...(calls.length > 0 ? [`[Assistant tool calls]: ${calls.join("; ")}`] : [])];
}

/** The files that the calls of these messages read or changed, as pi puts them after a summary. */
function filesOf(messages: readonly Message[]): string {
	const [read, changed] = [new Set<string>(), new Set<string>()];
	for (const message of messages) {
		const parts = message.role === "assistant" ? message.content : [];
		for (const part of parts) {
			if (part.type !== "toolCall" || typeof part.arguments.path !== "string") continue;
			if (part.name === "read") read.add(part.arguments.path);
			if (part.name === "write" || part.name === "edit") changed.add(part.arguments.path);
		}
	}
	const list = (tag: string, paths: string[]) => (paths.length > 0 ? `\n\n<${tag}>\n${paths.sort().join("\n")}\n</${tag}>` : "");
	return list("read-files", [...read].filter((path) => !changed.has(path))) + list("modified-files", [...changed]);
}

/** The messages that only the branch left has, the oldest first. The 2 branches have the same start. */
async function left({ from, leaf }: Question, runtime: Runtime, context: Context): Promise<Message[]> {
	if (leaf === undefined) return [];
	const { entries, contributions } = await runtime.context(from, context, { at: leaf });
	let first = entries.length;
	while (first > 0 && (await runtime.entry(entries[first - 1]!.id, context)) === undefined) first--;
	return contributions.slice(first).flat();
}

async function make({ question, instructions }: Now, runtime: Runtime, signal: AbortSignal, context: Context): Promise<Made> {
	const messages = await left(question, runtime, context);
	const texts = messages.flatMap(textOf);
	if (texts.length === 0) return { why: "there is nothing to summarize" };
	const { model: ref } = await runtime.agent(context);
	const model = ref && runtime.models.getModel(ref.provider, ref.modelId);
	if (!model) return { why: "the branch has no model" };
	const window = model.contextWindow || 128_000;
	const room = Math.max(window - RESERVE, window / 2) * CHARS_PER_TOKEN;
	const focus = instructions ? `\n\nAdditional focus: ${instructions}` : "";
	const text = `<conversation>\n${texts.join("\n\n").slice(-room)}\n</conversation>\n\n${PROMPT}${focus}`;
	const timestamp = runtime.now();
	const request = [
		{ role: "system" as const, content: SYSTEM, timestamp },
		{ role: "user" as const, content: [{ type: "text" as const, text }], timestamp },
	];
	const { deferred: _, ...stream } = runtime.settings.stream;
	const ask = () => runtime.models.completeSimple(model, { messages: request }, { ...stream, cacheRetention: "none", signal });
	const answer = await retryAssistantCall(ask, runtime.settings.retry, signal);
	const cost = { usage: answer.usage, model: `${answer.provider}/${answer.model}` };
	if (answer.stopReason !== "stop") return { ...cost, why: answer.errorMessage ?? `the answer ended with "${answer.stopReason}"` };
	const said = contentText(answer.content).trim();
	if (!said) return { ...cost, why: "the model gave no text" };
	return { ...cost, summary: PREAMBLE + said + filesOf(messages) };
}

type Now = { question: Question; cancel: AbortController; instructions?: string; end?: Promise<End> };

/** The question of the newest move, and its call. Only this memory has it: after a stop of the worker, no call goes on. */
export class Summaries {
	#now: Now | undefined;

	/** A move. In its commit, so no older question can add an entry after it. */
	moved = (question: Question | undefined) => (this.#now = question && { question, cancel: new AbortController() });

	knows = (id: string) => this.#now?.question.id === id;

	start({ id, instructions }: { id: string; instructions?: string }, durable: Harness, context: Context): Promise<End> | End {
		const now = this.#now;
		if (now?.question.id !== id) return UNKNOWN;
		Object.assign(now, { instructions });
		return (now.end ??= this.#run(now.question, durable, context));
	}
	async #run({ id, to }: Question, durable: Harness, context: Context): Promise<End> {
		// In the background, the call is no run: a send does not wait for it, and a Stop does not end it.
		const options = { ownership: { kind: "conversation" }, conversationId: to, background: true } as const;
		const task = await durable.commit((tx) => tx.createTask(this.#task, { id }, options), context);
		durable.resume();
		const { state } = await durable.waitForTask(task, context);
		return state.outcome.status === "completed" ? state.outcome.result : refused("Roam stopped the call");
	}
	/** Closes a question that did not start, then looks for its entry: a worker that stopped can have added it. */
	async ended({ id, to, at }: Pick<Question, "id" | "to" | "at">, durable: Harness, context: Context): Promise<End> {
		if (this.#now?.question.id === id) {
			if (this.#now.end) return this.#now.end;
			this.#now = undefined;
		}
		const next = { conversationId: to, order: "ascending", ...(at !== undefined && { minEntryId: (at + 1) as EntryId }) } as const;
		const [entry] = (await durable.commit((tx) => tx.scanEntries(next, 1), context)).items;
		return entry?.kind === SUMMARY && (entry.data as { id?: string }).id === id ? { done: true } : UNKNOWN;
	}
	cancel(id: string) {
		if (this.#now?.question.id === id) this.#now.cancel.abort();
	}

	/**
	 * Why no entry may come now: a check of the store and of this memory. The memory can change outside a commit: `main` is
	 * a copy of a row of the server. So the caller appends with no `await` after the check.
	 */
	async #checkOf(now: Now, tx: Tx): Promise<() => string | undefined> {
		const { to, at, main } = now.question;
		const leaf = await tx.latestEntryId(to);
		const { run } = await tx.doc(LiveDoc, to);
		return () => {
			if (this.#now !== now || main() !== to) return "the session moved again";
			if (now.cancel.signal.aborted) return "it was cancelled";
			if (leaf !== at) return "the branch has a new message";
			if (run !== undefined) return "a run is active on the branch";
		};
	}
	async #call(id: string, runtime: Runtime, context: Context) {
		const now = this.#now;
		if (now?.question.id !== id) return runtime.commit(() => ended(UNKNOWN), context);
		const { question, cancel } = now;
		const stop = AbortSignal.any([runtime.signal, cancel.signal, AbortSignal.timeout(LIMIT_MS)]);
		// A provider can ignore the signal, so the wait ends without it.
		const stopped = new Promise<Made>((resolve) => {
			const why = () => resolve({ why: cancel.signal.aborted ? "it was cancelled" : `the model gave no answer in ${LIMIT_MS / 1000} s` });
			stop.addEventListener("abort", why);
			if (stop.aborted) why();
		});
		const failed = (error: Error): Made => ({ why: error.message });
		// Before the call too: one that can add nothing must cost nothing.
		let early: string | undefined;
		await runtime.commit(async (tx) => {
			early = (await this.#checkOf(now, tx))();
			return undefined;
		}, context);
		const made = early ? { why: early } : await Promise.race([stopped, make(now, runtime, stop, context).catch(failed)]);
		const { summary, usage, model }: Made = made;
		await runtime.commit(async (tx) => {
			if (usage && model) await recordUsage(tx, question.to, "models", model, usage);
			const refusal = await this.#checkOf(now, tx);
			const why = made.why ?? refusal();
			if (why !== undefined || summary === undefined) return ended(refused(why ?? "no summary"));
			await tx.appendEntry(question.to, {
				kind: SUMMARY,
				data: { id, summary, usage: usage as never },
				model: [{ role: "user", content: [{ type: "text", text: forModel(summary) }], timestamp: runtime.now() }],
			});
			return ended({ done: true });
		}, context);
	}
	#task = defineTask<{ id: string }, { phase: "call" }, End>({
		name: treePlugin.id("summary"),
		version: 1,
		initial: () => ({ phase: "call" }),
		phases: { call: ({ input }, runtime, context) => this.#call(input.id, runtime, context) },
		abort: (_task, runtime, context) => runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }) as never, context),
	});
	extension = defineExtension({ name: treePlugin.id("summary"), tasks: [this.#task] });
}
const ended = (result: End) => ({ status: "terminal", outcome: { status: "completed", result } }) as const;
