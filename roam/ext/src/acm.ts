// acm: a request has only the start of each large result of `cacheTools`. The store keeps the whole one for `acm_read`.
import type { Context } from "@earendil-works/pi-roam/v1";
import { type Extension, GenerationTask, type HookApi, hook, type ToolExecutionApi } from "@earendil-works/pi-roam/v1/worker";
import { defineTool } from "@earendil-works/pi-roam/v1/worker/harness";
import { library, tell } from "./user.ts";

type Limits = { cacheTools: string[]; cacheMinChars: number; previewChars: number };
type Message = NonNullable<Awaited<ReturnType<HookApi["entry"]>>>["model"] extends readonly (infer M)[] | undefined ? M : never;
type Result = Extract<Message, { role: "toolResult" }>;
/** The most characters of 1 read. With its first line it is less than a result that is cut. */
const PAGE = 8900;
const AROUND = 200;

/** The text of a result with 1 text. A second text by Roam itself (`<harness>`) stays as it is. */
function onlyText({ content }: Result) {
	const [first, second, third] = content;
	const alone = !second || (!third && second.type === "text" && second.text.startsWith("<harness>\n"));
	return first?.type === "text" && alone ? first.text : undefined;
}
/** The key of a result. A provider can use the id of a call again. */
const callOf = ({ toolCallId, timestamp }: Result) => `${toolCallId} ${timestamp}`;

/** `at`, or 1 less if that is inside a character of 2 units, such as an emoji. */
const border = (text: string, at: number) => (/^[\ud800-\udbff][\udc00-\udfff]/.test(text.slice(at - 1, at + 1)) ? at - 1 : at);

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

export function acm(name: string, limits?: Limits): Extension {
	const { cacheTools, cacheMinChars, previewChars } = limits ?? (library("extensions/acm.json") as Limits);
	const whole = Number.isInteger(cacheMinChars) && Number.isInteger(previewChars);
	if (!Array.isArray(cacheTools) || !whole || previewChars < 0 || previewChars >= cacheMinChars)
		throw new Error("acm.json needs the list cacheTools and the whole numbers previewChars < cacheMinChars");
	/** The entry of each large result, which never changes. */
	const ids = new Map<string, number>();

	async function shorten(messages: readonly Message[], api: HookApi, context: Context) {
		const large = messages.filter(
			(message): message is Result =>
				message.role === "toolResult" && cacheTools.includes(message.toolName) && (onlyText(message)?.length ?? 0) >= cacheMinChars,
		);
		// Without the tool, the model could not get the rest.
		if (large.length === 0 || !(await api.agent(context)).tools.some((tool) => tool.name === "acm_read")) return undefined;
		let cursor: Parameters<HookApi["entries"]>[2];
		while (!large.every((result) => ids.has(callOf(result)))) {
			const page = await api.entries({}, 100, cursor, context);
			for (const { id, model } of page.items) if (model?.[0]?.role === "toolResult") ids.set(callOf(model[0]), id);
			cursor = page.next;
			if (cursor === undefined) break;
		}
		const cut = (result: Result) => {
			const [id, text] = [ids.get(callOf(result)), onlyText(result) as string];
			if (id === undefined) return result;
			const end = border(text, previewChars);
			const more = [{ id, offset: end }, { id, pattern: "plain text" }].map((args) => `acm_read(${JSON.stringify(args)})`);
			const note = `[acm: the first ${end} of ${text.length} characters. The rest: ${more.join(" or ")}]`;
			const short = `${text.slice(0, end)}\n${note}`;
			if (short.length >= text.length) return result;
			return { ...result, content: [{ type: "text" as const, text: short }, ...result.content.slice(1)] };
		};
		return { messages: messages.map((message) => (large.includes(message as Result) ? cut(message as Result) : message)) };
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
			// The history of this conversation only: a compaction keeps it, a branch that was left is not in it.
			const query = { conversationId: api.conversationId, minEntryId: id, maxEntryId: id } as never;
			const result = (await api.commit((tx) => tx.scanEntries(query, 1), context)).items[0]?.model?.[0];
			if (result?.role !== "toolResult") return { isError: true, output: [{ type: "text", text: `This branch has no tool result ${id}.` }] };
			const text = result.content.map((part) => (part.type === "text" ? part.text : "")).join("");
			const from = border(text, args.offset ?? 0);
			const to = border(text, Math.min(from + limit, text.length));
			const range = () => `[characters ${from} to ${to} of ${text.length}]\n${text.slice(from, to)}`;
			return { output: [{ type: "text", text: pattern ? find(text, pattern) : range() }] };
		},
	} as never);

	const beforeRequest = async ({ messages }: { readonly messages: readonly Message[] }, api: HookApi, context: Context) =>
		shorten(messages, api, context).catch((error) => tell("acm", error) as undefined);
	return { name, tools: [read], hooks: [hook(GenerationTask, { beforeRequest })] };
}
