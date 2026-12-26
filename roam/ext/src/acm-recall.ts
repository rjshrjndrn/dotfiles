// acm_recall: finds or reads the text of this branch, also what a slide or a compaction took out of the request, and
// the text of the other sessions of this Roam.
import { readdirSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import type { Context } from "@earendil-works/pi-roam/v1";
import type { HookApi, ToolExecutionApi } from "@earendil-works/pi-roam/v1/worker";
import { defineTool } from "@earendil-works/pi-roam/v1/worker/harness";
import type * as Search from "../../../pi/.pi/agent/acm-lib/session-search.ts";
import { border, KIND, type Message, textIn } from "./acm-view.ts";
import { library } from "./user.ts";

type Args = { query?: string; session?: string; id?: number; pattern?: string; offset?: number; limit?: number };
/** The most characters of 1 answer. With its first line, a read is less than a result that is cut. */
const PAGE = 8900;
const AROUND = 200;
const [HITS, PLACES] = [5, 3];
const SESSIONS = 50;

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

type Entry = { id: number; kind: string; model?: readonly Message[] };
type Session = { name: string; entries: (Entry & { sub: number })[]; fault?: string };

/**
 * All that is private to Roam: the files and the tables of its sessions. This session (its folder is `dir`) comes first,
 * then the newest ones. `sub`: not 0 for an entry of a subagent.
 */
function* otherSessions(dir: string | undefined, where: string, value: string | number, only?: string): Generator<Session> {
	if (!dir) return;
	const times = (file: string) => ["", "-wal"].map((end) => Number(statSync(file + end, { bigint: true, throwIfNoEntry: false })?.mtimeNs ?? 0));
	const read = (file: string, how: string) => {
		const db = new DatabaseSync(new URL(pathToFileURL(file) + how), { readOnly: true, timeout: 1000 });
		try {
			const rows = db.prepare(`SELECT e.record, c.owner_conversation_id AS sub FROM "pi.harness.durable:entries" e
				LEFT JOIN "pi.harness.durable:conversations" c ON c.id = e.conversation_id WHERE ${where}`);
			return rows.all(value).map(({ record, sub }) => ({ ...JSON.parse(String(record)), sub }));
		} finally {
			db.close();
		}
	};
	const load = (file: string) => {
		const before = String(times(file));
		// Each other open of a closed session leaves files. But this one gives wrong rows if the session opens now.
		const closed = before.endsWith(",0");
		const sure = () => !closed || String(times(file)) === before;
		try {
			const entries = read(file, closed ? "?immutable=1" : "");
			if (sure()) return entries;
		} catch (error) {
			if (sure()) throw error;
		}
		return read(file, "");
	};
	const names = readdirSync(dirname(dir)).filter((name) => only === undefined || name === only);
	const all = names.map((name) => ({ name, file: join(dirname(dir), name, "store.sqlite") })).map((one) => ({ ...one, at: times(one.file) }));
	const age = ({ name, at }: (typeof all)[number]) => (name === basename(dir) ? Number.POSITIVE_INFINITY : Math.max(...at));
	for (const { name, file } of all.filter(({ at }) => at[0]).sort((a, b) => age(b) - age(a)).slice(0, SESSIONS + 1)) {
		try {
			yield { name, entries: load(file) };
		} catch (error) {
			yield { name, entries: [], fault: `Older sessions: not readable (${(error as Error).message}).` };
		}
	}
}

/** Finds too much, never too little: JSON writes some characters in another way, and LIKE knows no case of `\u00c9`. */
const like = (word: string) => `%${word.replace(/[^!#-[\]-~]/gu, "%")}%`;

function ago(ms: number) {
	const hours = ms / 3_600_000;
	if (hours < 1) return `${Math.floor(hours * 60)} min ago`;
	return hours < 48 ? `${Math.floor(hours)} h ago` : `${Math.floor(hours / 24)} d ago`;
}

/**
 * `clean`: the text without secrets. It must come before each cut: `sec` does not know a part of a value.
 * `dir`: the folder of this session.
 */
export function recall(clean: (text: string) => string, dir: () => string | undefined, { scoreHit } = library("acm-lib/session-search.ts") as typeof Search) {
	async function search(query: string, api: ToolExecutionApi, context: Context) {
		const now = Date.now();
		const own = basename(dir() ?? "");
		const calls = new Map<string, string>();
		const [seen, found] = [new Set<number>(), new Set<string>()];
		let top: { id: number; session?: string; place: string; score: number; who: string; text: string; at: number }[] = [];
		let [matches, others, fault] = [0, 0, ""];
		const rate = ({ id, kind, model = [] }: Entry, place = "this session", session?: string) => {
			for (const message of model) {
				if (message.role === "assistant" && !session) for (const part of message.content) if (part.type === "toolCall") calls.set(part.id, JSON.stringify(part.arguments));
				const tool = message.role === "toolResult" ? message.toolName : "";
				if (message.role === "system" || tool.startsWith("acm_") || kind.startsWith(KIND)) continue;
				// A summary has the role of the person, but it is not the person's text.
				const role = message.role === "user" && kind !== "pi.harness.input" ? kind.slice(kind.lastIndexOf(".") + 1) : message.role;
				const text = searched(message);
				const score = scoreHit(query, text, role, tool, message.timestamp, now);
				if (score === 0) continue;
				matches++;
				found.add(session ?? own);
				// The id of a call can be the same in 2 sessions.
				const args = message.role === "toolResult" && !session ? calls.get(message.toolCallId) : undefined;
				const who = message.role === "toolResult" ? [tool, args].filter(Boolean).join(" ") : role;
				top = [...top, { id, session, place, score, who, text, at: message.timestamp }].sort((a, b) => b.score - a.score).slice(0, HITS);
			}
		};
		let cursor: Parameters<HookApi["entries"]>[2];
		do {
			const page = await api.commit((tx) => tx.scanEntries({ conversationId: api.conversationId, order: "ascending" }, 500, cursor), context);
			for (const entry of page.items) {
				seen.add(entry.id);
				rate(entry);
			}
			cursor = page.next;
		} while (cursor);
		const patterns = JSON.stringify(query.trim().split(/\s+/).map(like));
		for (const { name, entries, fault: why } of otherSessions(dir(), "EXISTS (SELECT 1 FROM json_each(?) WHERE e.record LIKE value)", patterns)) {
			if (why) fault = `\n${why}`;
			else if (name !== own) others++;
			for (const entry of entries) {
				if (name === own && seen.has(entry.id)) continue;
				const kin = entry.sub ? ", other conversation" : name === own ? ", other branch" : "";
				rate(entry, `session ${name}${kin}`, name);
			}
		}
		if (top.length === 0) return `[acm recall] No match in the ${seen.size} entries of this session${others ? ` and in ${others} other sessions` : ""}. Try other words.${fault}`;
		const words = new RegExp(query.trim().split(/\s+/).map(plain).join("|"), "gi");
		const rows = top.map(({ id, place, who, text, at }, index) => {
			const name = clean(who);
			const around = [...places(clean(text), words)].slice(0, PLACES).map((line) => `   ${line}`);
			return `#${index + 1} ${place} | id ${id} | ${name.slice(0, border(name, AROUND))} | ${ago(now - at)}\n${around.join("")}`;
		});
		const answer = `[acm recall] ${matches} match${matches === 1 ? "" : "es"} in ${found.size} session${found.size === 1 ? "" : "s"}, top ${top.length}:\n${rows.join("")}`.trimEnd();
		const reads = [top.find(({ session }) => !session), top.find(({ session }) => session)].flatMap((hit) => (hit ? [`acm_recall(${JSON.stringify({ session: hit.session, id: hit.id })})`] : []));
		const last = `${fault}\nRead: ${reads.join(" | ")}`;
		return answer.slice(0, border(answer, PAGE - last.length)) + last;
	}

	return defineTool({
		name: "acm_recall",
		description:
			"Find old text of this conversation, also what is no longer in your context, and of older sessions. Give `query`: key words, not a sentence. " +
			"Or read 1 entry by its `id` (and its `session`, if the answer names one): give `pattern` (plain text) for the places that have it, or `offset` and `limit` (characters).",
		direct: true,
		// In the result of a script, the next search would find this answer.
		callers: ["model"],
		parameters: {
			type: "object",
			properties: {
				query: { type: "string", minLength: 1, maxLength: 1000 },
				session: { type: "string" },
				id: { type: "integer" },
				pattern: { type: "string", minLength: 1 },
				offset: { type: "integer", minimum: 0 },
				// 1 could be half of a character, so an empty part for ever.
				limit: { type: "integer", minimum: 2, maximum: PAGE },
			},
		},
		execute: async ({ query, session, id, pattern, offset = 0, limit = PAGE }: Args, api: ToolExecutionApi, context: Context) => {
			const say = (text: string, isError = false) => ({ isError, output: [{ type: "text", text }] });
			if (id === undefined) return query ? say(await search(query, api, context)) : say("Give `query` or `id`.", true);
			const [old] = session === undefined ? [] : otherSessions(dir(), "e.id = ?", id, session);
			if (session !== undefined && !old) return say("This session is not on this Roam now.", true);
			if (old?.fault) return say(old.fault, true);
			const model = (old ? old.entries[0] : await entryOf(id, api, context))?.model;
			if (!model?.length) return say(`This ${old ? "session" : "branch"} has no entry ${id} with a message.`, true);
			const text = clean(model.map(textIn).join("\n"));
			if (pattern) return say(find(text, pattern));
			const from = border(text, offset);
			const to = border(text, Math.min(from + limit, text.length));
			return say(`[characters ${from} to ${to} of ${text.length}]\n${text.slice(from, to)}`);
		},
	} as never);
}
