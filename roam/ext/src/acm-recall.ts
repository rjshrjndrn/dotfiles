// acm_recall: finds or reads the text of this branch, also what a slide or a compaction took out of the request, and
// the text of the other sessions of this Roam, of pi's own old sessions and of the project notes.
import { spawn } from "node:child_process";
import { createReadStream, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Readable } from "node:stream";
import { pathToFileURL } from "node:url";
import type { Context } from "@earendil-works/pi-roam/v1";
import type { HookApi, ToolExecutionApi } from "@earendil-works/pi-roam/v1/worker";
import { defineTool } from "@earendil-works/pi-roam/v1/worker/harness";
import type * as Search from "../../../pi/.pi/agent/acm-lib/session-search.ts";
import type { notes } from "./acm-notes.ts";
import { border, KIND, type Message, textIn } from "./acm-view.ts";
import { library } from "./user.ts";

type Args = { query?: string; session?: string; note?: string; id?: number; pattern?: string; offset?: number; limit?: number };
/** The most characters of 1 answer. With its first line, a read is less than a result that is cut. */
const PAGE = 8900;
const AROUND = 200;
const [HITS, PLACES, NOTES] = [5, 3, 3];
/** The most characters of 1 note in a list, so that a very long word leaves room for the last line. */
const NOTE = 2000;
const SESSIONS = 50;
/** The time limit of the search in pi's files. */
const PI_MS = 3000;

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
type Session = { name: string; entries: (Entry & { sub: number })[]; fault?: string; limit?: string };

/**
 * All that is private to Roam: the files and the tables of its sessions. This session (its folder is `dir`) comes first,
 * then the newest ones. `sub`: not 0 for an entry of a subagent. `limit`: only in the last one, if there are more.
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
	const stored = all.filter(({ at }) => at[0]).sort((a, b) => age(b) - age(a));
	for (const { name, file } of stored.slice(0, SESSIONS + 1)) {
		try {
			yield { name, entries: load(file) };
		} catch (error) {
			yield { name, entries: [], fault: `Older sessions: not readable (${(error as Error).message}).` };
		}
	}
	if (stored.length > SESSIONS + 1) yield { name: basename(dir), entries: [], limit: `\nOlder sessions: the newest ${SESSIONS} of ${stored.length - 1} searched.` };
}

/** pi's files for a folder, the newest first. The name of the folder is a rule of pi's session manager. */
function piFiles(cwd: string | undefined) {
	const folder = join(homedir(), ".pi/agent/sessions", `--${cwd?.slice(1).replace(/[/:]/g, "-")}--`);
	const names = cwd && statSync(folder, { throwIfNoEntry: false }) ? readdirSync(folder).filter((name) => name.endsWith(".jsonl")) : [];
	const files = names.map((name) => ({ name, stat: statSync(join(folder, name), { throwIfNoEntry: false }) })).filter(({ stat }) => stat?.isFile());
	return { folder, files: files.map(({ name, stat }) => ({ name, at: Number(stat?.mtimeMs) })).sort((a, b) => b.at - a.at) };
}

/** The lines of a stream. `readline` also cuts at U+2028, and JSON can have that character. */
async function* linesOf(input: Readable) {
	let rest = "";
	for await (const part of input.setEncoding("utf8")) {
		const [end, ...next] = part.split("\n");
		rest += end;
		for (const line of next) {
			yield rest;
			rest = line;
		}
	}
	if (rest) yield rest;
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
export function recall(clean: (text: string) => string, dir: () => string | undefined, { scoreHit, parseJsonlLine } = library("acm-lib/session-search.ts") as typeof Search, notesOf?: ReturnType<typeof notes>["all"], cwdOf?: ReturnType<typeof notes>["folder"], ms = PI_MS) {
	/** A line of a pi file as an entry. It has only text: no thinking, call or image. */
	function piEntry(line: string, id: number, at: number): Entry {
		const { role = "", toolName, content, ts = "" } = parseJsonlLine(line) ?? {};
		const model = ["user", "assistant", "toolResult"].includes(role) ? [{ role, toolName, content: [{ type: "text", text: content }], timestamp: Date.parse(ts) || at }] : [];
		return { id, kind: "pi.harness.input", model: model as never };
	}

	/** Gives each line with a word of `query` to `rate`. The answer: why it did not read all files. */
	async function searchPi(query: string, api: ToolExecutionApi, context: Context, rate: (entry: Entry, place: string, session: string) => void) {
		const limit = AbortSignal.timeout(ms);
		const signal = AbortSignal.any([limit, context.abortSignal ?? []].flat());
		let [last, total] = [0, 0];
		try {
			const { folder, files } = piFiles(await cwdOf?.(api, context));
			total = files.length;
			if (total === 0) return "";
			const words = query.trim().split(/\s+/).flatMap((word) => ["-e", JSON.stringify(word).slice(1, -1)]);
			// 1 thread keeps the order of the files.
			const rg = spawn("rg", ["--no-config", "--json", "-j1", "-F", "-i", ...words, "--", ...files.map(({ name }) => name)], { cwd: folder, stdio: ["ignore", "pipe", "pipe"], signal, killSignal: "SIGKILL" });
			let said = "";
			rg.stderr.on("data", (part) => (said += part));
			const ended = new Promise<void>((resolve, reject) => rg.on("error", reject).on("close", (code) => (code === 0 || code === 1 ? resolve() : reject(new Error(said.split("\n")[0] || "rg was stopped")))));
			const read = async () => {
				for await (const line of linesOf(rg.stdout)) {
					if (signal.aborted) return;
					const { type, data } = JSON.parse(line);
					if (type !== "match") continue;
					last = files.findIndex(({ name }) => name === data.path.text);
					rate(piEntry(data.lines.text, data.line_number, files[last].at), `pi ${files[last].name}`, `pi:${files[last].name}`);
				}
			};
			await Promise.all([ended, read()]);
		} catch (error) {
			if (!limit.aborted) return `\nOld pi files: not readable (${(error as Error).message}).`;
		}
		return limit.aborted ? `\nOld pi files: stopped after ${PI_MS / 1000} s, at least the newest ${last} of ${total} read. Use rarer words.` : "";
	}

	/** 1 line of a pi file. The name comes from the model, so it must be a name of the list. */
	async function readPi(name: string, id: number, api: ToolExecutionApi, context: Context): Promise<Session | undefined> {
		const { folder, files } = piFiles(await cwdOf?.(api, context));
		const file = files.find((file) => file.name === name);
		if (!file) return;
		let at = 0;
		for await (const line of linesOf(createReadStream(join(folder, name)))) if (++at === id) return { name, entries: [{ ...piEntry(line, id, file.at), sub: 0 }] };
		return { name, entries: [] };
	}

	/** The project notes. `reason`: why this place has none. `fault`: an error. */
	async function project(api: ToolExecutionApi, context: Context): Promise<{ list: { id: string; files: string; text: string; at: number }[]; reason?: string; fault?: string }> {
		try {
			const { result = [], reason } = (await notesOf?.(api, context)) ?? {};
			const list = result.map(({ id, summary, keyTerms, files, timestamp }) => ({ id, files: files.join(", "), text: [summary || keyTerms, ...files].join("\n"), at: timestamp }));
			return { list, reason: reason && `[acm] ${reason}` };
		} catch (error) {
			return { list: [], fault: `Project notes: not readable (${(error as Error).message}).` };
		}
	}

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
				if (message.role === "system" || tool.startsWith("acm_") || (kind.startsWith(KIND) && kind !== `${KIND}kept`)) continue;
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
		for (const { name, entries, fault: why, limit = "" } of otherSessions(dir(), "EXISTS (SELECT 1 FROM json_each(?) WHERE e.record LIKE value)", patterns)) {
			if (why) fault = `\n${why}`;
			else if (name !== own) others++;
			fault += limit;
			for (const entry of entries) {
				if (name === own && seen.has(entry.id)) continue;
				const kin = entry.sub ? ", other conversation" : name === own ? ", other branch" : "";
				rate(entry, `session ${name}${kin}`, name);
			}
		}
		fault += await searchPi(query, api, context, rate);
		const { list, fault: unread } = await project(api, context);
		if (unread) fault += `\n${unread}`;
		const rated = list.map((note) => ({ ...note, score: scoreHit(query, note.text, "user", "", note.at, now) })).filter(({ score }) => score > 0);
		const best = rated.sort((a, b) => b.score - a.score).slice(0, NOTES);
		const words = new RegExp(query.trim().split(/\s+/).map(plain).join("|"), "gi");
		const row = (start: string, who: string, text: string, at: number) => {
			const name = clean(who);
			const around = [...places(clean(text), words)].slice(0, PLACES).map((line) => `   ${line}`);
			return `${start} | ${name && `${name.slice(0, border(name, AROUND))} | `}${ago(now - at)}\n${around.join("")}`;
		};
		const count = (matches: number) => `${matches} match${matches === 1 ? "" : "es"}`;
		const rows = top.map(({ id, place, who, text, at }, index) => row(`#${index + 1} ${place} | id ${id}`, who, text, at));
		const none = `[acm recall] No match in the ${seen.size} entries of this session${others ? ` and in ${others} other sessions` : ""}. Try other words.`;
		const answer = top.length === 0 ? none : `[acm recall] ${count(matches)} in ${found.size} session${found.size === 1 ? "" : "s"}, top ${top.length}:\n${rows.join("")}`.trimEnd();
		const noteRows = best.map(({ id, files, text, at }) => row(`note ${id}`, files, text, at)).map((text) => `\n${text.slice(0, border(text, NOTE)).trimEnd()}`);
		if (best.length > 0) fault += `\nProject notes, ${count(rated.length)}, top ${best.length}:${noteRows.join("")}`;
		const reads = [/^$/, /^(?!$|pi:)/, /^pi:/].map((kind) => top.find(({ session = "" }) => kind.test(session))).flatMap((hit) => (hit ? [{ session: hit.session, id: hit.id }] : []));
		const reading = [...reads, ...best.slice(0, 1).map(({ id }) => ({ note: id }))].map((args) => `acm_recall(${JSON.stringify(args)})`);
		const last = `${fault}${reading.length > 0 ? `\nRead: ${reading.join(" | ")}` : ""}`;
		return answer.slice(0, border(answer, PAGE - last.length)) + last;
	}

	return defineTool({
		name: "acm_recall",
		description:
			"Find old text of this conversation, also what is no longer in your context, of older sessions (also those of pi) and of all project notes. Give `query`: key words, not a sentence. " +
			"Or read 1 entry by its `id` (and its `session`, if the answer names one), or 1 project note by `note`: give `pattern` (plain text) for the places that have it, or `offset` and `limit` (characters).",
		direct: true,
		// In the result of a script, the next search would find this answer.
		callers: ["model"],
		parameters: {
			type: "object",
			properties: {
				query: { type: "string", minLength: 1, maxLength: 1000 },
				session: { type: "string" },
				note: { type: "string", minLength: 1 },
				id: { type: "integer" },
				pattern: { type: "string", minLength: 1 },
				offset: { type: "integer", minimum: 0 },
				// 1 could be half of a character, so an empty part for ever.
				limit: { type: "integer", minimum: 2, maximum: PAGE },
			},
		},
		execute: async ({ query, session, note, id, pattern, offset = 0, limit = PAGE }: Args, api: ToolExecutionApi, context: Context) => {
			const say = (text: string, isError = false) => ({ isError, output: [{ type: "text", text }] });
			const show = (raw: string) => {
				const text = clean(raw);
				if (pattern) return say(find(text, pattern));
				const from = border(text, offset);
				const to = border(text, Math.min(from + limit, text.length));
				return say(`[characters ${from} to ${to} of ${text.length}]\n${text.slice(from, to)}`);
			};
			if (note !== undefined) {
				const { list, reason, fault } = await project(api, context);
				const found = list.find(({ id }) => id === note);
				return found ? show(found.text) : say(reason ?? fault ?? `No note ${note}. A deleted note is gone.`, true);
			}
			if (id === undefined) return query ? say(await search(query, api, context)) : say("Give `query` or `id`.", true);
			const pi = session?.startsWith("pi:") ? session.slice(3) : undefined;
			const [old] = pi !== undefined ? [await readPi(pi, id, api, context)] : session === undefined ? [] : otherSessions(dir(), "e.id = ?", id, session);
			if (session !== undefined && !old) return say(pi === undefined ? "This session is not on this Roam now." : "This pi session is not in the pi files of this folder.", true);
			if (old?.fault) return say(old.fault, true);
			const model = (old ? old.entries[0] : await entryOf(id, api, context))?.model;
			if (!model?.length) return say(`This ${old ? "session" : "branch"} has no entry ${id} with a message.`, true);
			return show(model.map(textIn).join("\n"));
		},
	} as never);
}
