// acm_recall: finds or reads the text of this branch, also what a slide or a compaction took out of the request.
import type { Context } from "@earendil-works/pi-roam/v1";
import type { EntryId, HookApi, ToolExecutionApi } from "@earendil-works/pi-roam/v1/worker";
import { defineTool } from "@earendil-works/pi-roam/v1/worker/harness";
import type * as Search from "../../../pi/.pi/agent/acm-lib/session-search.ts";
import { border, KIND, type Message, textIn } from "./acm-view.ts";
import { library } from "./user.ts";

type Args = { query?: string; id?: number; pattern?: string; offset?: number; limit?: number };
/** The most characters of 1 answer. With its first line, a read is less than a result that is cut. */
const PAGE = 8900;
const AROUND = 200;
const [HITS, PLACES] = [5, 3];

const plain = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The places of `what`, each with the text around it on its line. */
function* places(text: string, what: RegExp) {
	for (let hit = what.exec(text); hit; hit = what.exec(text)) {
		const next = hit.index + hit[0].length;
		const line = text.indexOf("\n", next);
		const from = border(text, Math.max(hit.index - AROUND, hit.index === 0 ? 0 : text.lastIndexOf("\n", hit.index - 1) + 1));
		what.lastIndex = border(text, Math.min(next + AROUND, line === -1 ? text.length : line));
		yield `${from}: ${text.slice(from, what.lastIndex)}\n`;
	}
}

function find(text: string, pattern: string) {
	let found = "";
	for (const place of places(text, new RegExp(plain(pattern), "g"))) {
		if (found.length + place.length > PAGE) return `${found}[more: use a longer text]`;
		found += place;
	}
	return found.trimEnd() || `No "${pattern}" in the ${text.length} characters. It must be the plain text, not a regular expression.`;
}

/** What a search reads of a message: not the calls of acm, and not Roam's tag with the name of the person. */
function searched({ content }: Message) {
	if (typeof content === "string") return content;
	return textIn({ content: content.filter((part) => (part.type === "text" ? !/^<sender [^>]*\/>$/.test(part.text) : part.type === "toolCall" && !part.name.startsWith("acm_"))) as never });
}

/** An entry of this conversation only: a compaction keeps it, a branch that was left is not in it. */
export async function entryOf(id: number, api: ToolExecutionApi, context: Context) {
	const query = { conversationId: api.conversationId, minEntryId: id, maxEntryId: id } as never;
	return (await api.commit((tx) => tx.scanEntries(query, 1), context)).items[0];
}

function ago(ms: number) {
	const hours = ms / 3_600_000;
	if (hours < 1) return `${Math.floor(hours * 60)} min ago`;
	return hours < 48 ? `${Math.floor(hours)} h ago` : `${Math.floor(hours / 24)} d ago`;
}

/** `clean`: the text without secrets. It must come before each cut: `sec` does not know a part of a value. */
export function recall(clean: (text: string) => string, { scoreHit } = library("acm-lib/session-search.ts") as typeof Search) {
	async function search(query: string, api: ToolExecutionApi, context: Context) {
		const now = Date.now();
		const calls = new Map<string, string>();
		let top: { id: EntryId; score: number; who: string; text: string; at: number }[] = [];
		let [read, matches] = [0, 0];
		let cursor: Parameters<HookApi["entries"]>[2];
		do {
			const page = await api.commit((tx) => tx.scanEntries({ conversationId: api.conversationId, order: "ascending" }, 500, cursor), context);
			read += page.items.length;
			for (const { id, kind, model = [] } of page.items) for (const message of model) {
				if (message.role === "assistant") for (const part of message.content) if (part.type === "toolCall") calls.set(part.id, JSON.stringify(part.arguments));
				const tool = message.role === "toolResult" ? message.toolName : "";
				if (message.role === "system" || tool.startsWith("acm_") || kind.startsWith(KIND)) continue;
				// A summary has the role of the person, but it is not the person's text.
				const role = message.role === "user" && kind !== "pi.harness.input" ? kind.slice(kind.lastIndexOf(".") + 1) : message.role;
				const text = searched(message);
				const score = scoreHit(query, text, role, tool, message.timestamp, now);
				if (score === 0) continue;
				matches++;
				const who = message.role === "toolResult" ? `${tool} ${calls.get(message.toolCallId) ?? ""}` : role;
				top = [...top, { id, score, who, text, at: message.timestamp }].sort((a, b) => b.score - a.score).slice(0, HITS);
			}
			cursor = page.next;
		} while (cursor);
		if (top.length === 0) return `[acm recall] No match in the ${read} entries of this session. Try other words.`;
		const words = new RegExp(query.trim().split(/\s+/).map(plain).join("|"), "gi");
		const rows = top.map(({ id, who, text, at }, index) => {
			const name = clean(who);
			const around = [...places(clean(text), words)].slice(0, PLACES).map((place) => `   ${place}`);
			return `#${index + 1} this session | id ${id} | ${name.slice(0, border(name, AROUND))} | ${ago(now - at)}\n${around.join("")}`;
		});
		const answer = `[acm recall] ${matches} match${matches === 1 ? "" : "es"} in 1 session, top ${top.length}:\n${rows.join("")}`.trimEnd();
		const last = `\nRead: acm_recall({"id":${top[0].id}})`;
		return answer.slice(0, border(answer, PAGE - last.length)) + last;
	}

	return defineTool({
		name: "acm_recall",
		description:
			"Find old text of this conversation, also what is no longer in your context. Give `query`: key words, not a sentence. " +
			"Or read 1 entry by its `id`: give `pattern` (plain text) for the places that have it, or `offset` and `limit` (characters).",
		direct: true,
		// In the result of a script, the next search would find this answer.
		callers: ["model"],
		parameters: {
			type: "object",
			properties: {
				query: { type: "string", minLength: 1 },
				id: { type: "integer" },
				pattern: { type: "string", minLength: 1 },
				offset: { type: "integer", minimum: 0 },
				// 1 could be half of a character, so an empty part for ever.
				limit: { type: "integer", minimum: 2, maximum: PAGE },
			},
		},
		execute: async ({ query, id, pattern, offset = 0, limit = PAGE }: Args, api: ToolExecutionApi, context: Context) => {
			const say = (text: string, isError = false) => ({ isError, output: [{ type: "text", text }] });
			if (id === undefined) return query ? say(await search(query, api, context)) : say("Give `query` or `id`.", true);
			const model = (await entryOf(id, api, context))?.model;
			if (!model?.length) return say(`This branch has no entry ${id} with a message.`, true);
			const text = clean(model.map(textIn).join("\n"));
			if (pattern) return say(find(text, pattern));
			const from = border(text, offset);
			const to = border(text, Math.min(from + limit, text.length));
			return say(`[characters ${from} to ${to} of ${text.length}]\n${text.slice(from, to)}`);
		},
	} as never);
}
