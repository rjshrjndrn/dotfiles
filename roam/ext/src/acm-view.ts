// The view of acm: which messages 1 request shows. Nothing here reads or writes; acm.ts does.
import type { HookApi } from "@earendil-works/pi-roam/v1/worker";
import { extPlugin } from "../plugin.ts";

export type Message = NonNullable<NonNullable<Awaited<ReturnType<HookApi["entry"]>>>["model"]>[number];
/** The parts of an entry of Roam that acm uses. */
export type Entry = { readonly id: number; readonly kind: string; readonly head?: number; readonly data?: unknown; readonly model?: readonly Message[] };
export type Limits = { cacheTools: string[]; cacheMinChars: number; previewChars: number; ephemeralTools?: string[]; clearMinChars?: number; autoPrunePercent?: number };
/** `at`: the time of the pinned message. `message`: what the entry with this id has. In a copy of a session that can be another one. */
export type Pin = { at: number; message?: Message };
/** An entry with a message of the role `user`. */
type FromUser = Entry & { readonly model: readonly [Message, ...Message[]] };
/**
 * `last`: the newest entry that is in the state. `ids`: the entries of each message key, the oldest first. `slide`: the first entry after the cut.
 * `cut`: the newest one. `landed`: the calls of `acm_slide` with an entry. `latest`: the newest questions. `asked`: those that the newest cut carries.
 * `summary`: the newest cut, if Roam made it. `summaries`: the newest that a slide replaced. `questions`: the ids of all.
 * `ask`: the newest one. `slides`: the cuts after the newest question, also those of Roam, with the tokens of the first answer after each.
 * `clears`: what `acm_clear` took. `clearBefore`: of the newest slide, where its old results end.
 */
export type State = {
	last: number;
	ids: Map<string, number[]>;
	pins: Map<number, Pin>;
	briefing?: string;
	slide?: number;
	landed: Set<string>;
	cut?: number;
	latest: FromUser[];
	asked: FromUser[];
	summary?: FromUser;
	summaries: FromUser[];
	questions: number[];
	ask: number;
	slides: { id: number; first?: number }[];
	clears: Set<number>;
	clearBefore?: number;
};
/** 1 message of a request. No `id`: it has no entry. */
export type Row = { message: Message; id?: number; pin?: boolean };
type Result = Extract<Message, { role: "toolResult" }>;

/** The start of the kind of each entry of acm. */
export const KIND = `${extPlugin.id("acm")}.`;

/** A provider can use the id of a call again, so the time is a part of the key. */
const keyOf = (message: Message) => `${message.role} ${message.timestamp} ${message.role === "toolResult" ? message.toolCallId : ""}`;

/** What acm asks the model at the limit, and what `/acm-prune` means. pi has the same text. */
export const ASK = `Compact this session now. Do NOT ask for confirmation.
Don't skip pinning because the data is written to file. This is your context
Steps, in order:
1. Call acm_map to see the current entries and their IDs.
2. Review the ALREADY-PINNED entries. Unpin any that are no longer
   useful: superseded decisions, stale intermediate results, or
   anything irrelevant to the current task. Call acm_pin with those
   entry IDs and action: unpin.
3. Identify the IMPORTANT entries not yet pinned: durable decisions,
   final results/summaries, config or design conclusions, and
   anything needed to continue the current task. Skip routine tool
   output, intermediate steps, and noise. Call acm_pin with those
   entry IDs and action: pin.
4. Call acm_slide to discard the rest.
   acm_slide is REFUSED until steps 1 and 3 are done (acm_map, then
   at least one successful acm_pin pin).
5. Report in 1-3 lines: what was unpinned, pinned, and slide result.
6. If you were in the middle of a task, resume it.`;

const isFromUser = (entry: Entry): entry is FromUser => entry.model?.[0]?.role === "user";
const isCommand = (message: Message) => message.role === "user" && saidIn(message).trim() === "/acm-prune";
/** An ask of acm, or `/acm-prune` of the person. */
export const isAsk = (entry: Entry) => isFromUser(entry) && (isCommand(entry.model[0]) || saidIn(entry.model[0]).trim() === ASK);
/** An input of Roam by a person or a parent. Not the report of a subagent, not a `!command`, not an ask of acm, and not the message of a cut. */
export function isQuestion(entry: Entry): entry is FromUser {
	// Not `inputAuthor` of Roam: it throws on an input without data.
	const { harness, author } = (entry.data ?? {}) as { harness?: string; author?: { kind: string; name: string } };
	if (!isFromUser(entry) || isAsk(entry) || entry.head !== undefined || (entry.kind !== "pi.harness.input" && harness !== "drawn")) return false;
	// No subagent can have the name `main`. Roam's flag `main` is not there for the task from another branch.
	return author?.kind === "conversation" ? author.name === "main" : author?.kind !== "subagent" && author?.kind !== "plugin";
}

const [CARRIED, CARRIED_CHARS, SUMMARIES] = [5, 8000, 2];
/** The newest questions that are not too long together, and always the newest one. */
function carriedOf(latest: FromUser[]) {
	let chars = 0;
	return latest.slice(latest.findLastIndex(({ model }, at) => (chars += saidIn(model[0]).length) > CARRIED_CHARS && at < latest.length - 1) + 1);
}

/** Puts the entries of a branch, the oldest first, into its state. */
export function fold(history: readonly Entry[], state: State = { last: 0, ids: new Map(), pins: new Map(), landed: new Set(), latest: [], asked: [], summaries: [], questions: [], ask: 0, slides: [], clears: new Set() }) {
	for (const entry of history) {
		const { id, kind, data, model, head } = entry;
		// 2 calls can read the same entries at the same time.
		if (id <= state.last) continue;
		state.last = id;
		for (const key of (model ?? []).map(keyOf)) state.ids.set(key, [...(state.ids.get(key) ?? []), id]);
		if (kind === `${KIND}pin`) {
			const { add = [], del = [] } = data as { add?: { id: number; at: number }[]; del?: number[] };
			for (const { id, at } of add) state.pins.set(id, { at });
			for (const id of del) state.pins.delete(id);
		}
		if (kind === `${KIND}kept`) state.pins.set(id, { at: model?.[0]?.timestamp ?? 0 });
		if (kind === `${KIND}briefing`) state.briefing ??= (data as { text: string }).text;
		if (kind === `${KIND}clear`) for (const id of (data as { ids: number[] }).ids) state.clears.add(id);
		if (isQuestion(entry)) {
			state.latest = [...state.latest, entry].slice(-CARRIED);
			state.questions.push(id);
			state.slides = [];
		}
		if (isAsk(entry)) state.ask = id;
		const [message] = model ?? [];
		if (message?.role === "assistant" && message.stopReason !== "error" && message.stopReason !== "aborted")
			for (const slide of state.slides) slide.first ??= message.usage?.totalTokens;
		if (head === undefined) continue;
		state.cut = id;
		state.slides.push({ id });
		state.asked = carriedOf(state.latest);
		const own = kind === `${KIND}slide`;
		if (own) {
			const { call, clearBefore } = data as { call: string; clearBefore?: number };
			state.slide = head;
			state.clearBefore = clearBefore;
			state.landed.add(call);
			if (state.summary) state.summaries = [...state.summaries, state.summary].slice(-SUMMARIES);
		}
		state.summary = !own && isFromUser(entry) ? entry : undefined;
	}
	return state;
}

/** `at`, or 1 less if that is inside a character of 2 units, such as an emoji. */
export const border = (text: string, at: number) => (/^[\ud800-\udbff][\udc00-\udfff]/.test(text.slice(at - 1, at + 1)) ? at - 1 : at);

/** The text of a result with 1 text. A second text by Roam itself (`<harness>`) stays as it is. */
function onlyText({ content }: Result) {
	const [first, second, third] = content;
	const alone = !second || (!third && second.type === "text" && second.text.startsWith("<harness>\n"));
	return first?.type === "text" && alone ? first.text : undefined;
}

/** A large result of `cacheTools` as its start and the call for the rest. */
function shorten(message: Message, id: number | undefined, { cacheTools, cacheMinChars, previewChars }: Limits): Message {
	if (id === undefined || message.role !== "toolResult" || !cacheTools.includes(message.toolName)) return message;
	const text = onlyText(message) ?? "";
	if (text.length < cacheMinChars) return message;
	const end = border(text, previewChars);
	const more = [{ id, offset: end }, { id, pattern: "plain text" }].map((args) => `acm_recall(${JSON.stringify(args)})`);
	const short = `${text.slice(0, end)}\n[acm: the first ${end} of ${text.length} characters. The rest: ${more.join(" or ")}]`;
	return short.length < text.length ? { ...message, content: [{ type: "text", text: short }, ...message.content.slice(1)] } : message;
}

/** The start of the result of `acm_slide`. After that, Roam can drop the slide without a word. */
export const REQUESTED = "[acm] Slide requested";
/** The result of `acm_slide`, or the truth if its slide has no entry. */
function honest(message: Message, { landed }: State): Message {
	if (message.role !== "toolResult" || message.toolName !== "acm_slide" || landed.has(message.toolCallId)) return message;
	if (!onlyText(message)?.startsWith(REQUESTED)) return message;
	return { ...message, content: [{ type: "text", text: "[acm] This slide did not land: a newer cut came first." }, ...message.content.slice(1)] };
}

/** Where the last 4 to 7 turns of the user start. It moves only at each 4th turn: each move changes old text, which breaks the cache of the provider. */
function recentFrom({ questions, clearBefore = 0 }: State) {
	const turn = questions.length > 4 ? questions[1 + 4 * Math.floor((questions.length - 5) / 4)] : 0;
	return Math.max(turn, clearBefore);
}

/** OpenAI Responses refuses a call or a text without the reasoning that came with it. The message tells its own `api`, so a new model changes no old message. */
function withoutThinking(message: Message): Message {
	if (message.role !== "assistant" || !message.content.some(({ type }) => type === "thinking") || message.api.endsWith("-responses")) return message;
	const content = message.content.filter(({ type }) => type !== "thinking");
	return { ...message, content: content.length > 0 ? content : [{ type: "text", text: "[thinking removed]" }] };
}

const CLEAR_MIN = 400;
/** The text of a message without its calls and Roam's tag with the name of the person. */
function saidIn({ content }: Message) {
	const text = typeof content === "string" ? content : content.flatMap((part) => (part.type === "text" ? part.text : [])).join("\n");
	return text.replace(/^<sender [^>]*\/>\n?/, "");
}
/** A message as its size, some key words and the call that reads it. Nothing, if that is not shorter. */
function stub(message: Message, id: number, args: object | undefined, once: boolean): Message | undefined {
	const [said, name] = [saidIn(message), nameOf(message)];
	const given = JSON.stringify(args) ?? "";
	const keys = [...new Set(said.slice(0, 500).match(/[\p{L}\p{N}_./-]{4,}/gu))].slice(0, 10).join(", ");
	const parts = [
		`${message.role === "toolResult" ? "cleared" : "compacted"}: ${name} | id ${id} | ${said.length} chars`,
		...(given ? [`args ${given.length > 200 ? `${given.slice(0, border(given, 200))}…` : given}`] : []),
		...(keys ? [`keys: ${keys}`] : []),
	];
	// The end of a command has its result or its error.
	const tail = name === "bash" ? `[${said.split("\n").length} lines] tail:\n${said.slice(border(said, Math.max(0, said.length - 300)))}\n` : "";
	const calls = [{ id }, { id, pattern: "plain text" }].map((call) => `acm_recall(${JSON.stringify(call)})`);
	const text = once ? `[cleared: ${name} | id ${id} | call it again]` : `[${parts.join(" | ")}]\n${tail}Get it: ${calls.join(" or ")}`;
	if (text.length >= said.length) return undefined;
	if (typeof message.content === "string") return { ...message, content: [{ type: "text", text }] } as Message;
	// Each text of an answer stays as a part: OpenAI Responses knows it by its id.
	const first = message.content.findIndex(({ type }) => type === "text");
	const rest = message.role === "assistant" ? [{ text: "…" }] : [];
	return { ...message, content: message.content.flatMap((part, at): object[] => (part.type !== "text" ? [part] : (at === first ? [{ text }] : rest).map((other) => ({ ...part, ...other })))) } as Message;
}

export type Choice = { ids?: number[]; olderThanMinutes?: number; minChars?: number; messages?: boolean };
/** What `acm_clear` takes of a history, and which of its `ids` it leaves: a pin, the newest question, what a cut carries, and each entry that a cut made or removed. */
export function toClear(history: readonly Entry[], { ids, olderThanMinutes, minChars, messages = false }: Choice, now: number, clearMinChars = CLEAR_MIN) {
	const state = fold(history);
	const head = history.findLast(({ head }) => head !== undefined)?.head ?? 0;
	const least = minChars ?? (ids ? 0 : messages ? 1000 : clearMinChars);
	const taken = history.filter((entry) => {
		const [message] = entry.model ?? [];
		if (!message || entry.id < head || entry === state.latest.at(-1) || state.asked.includes(entry as FromUser) || state.clears.has(entry.id) || state.pins.get(entry.id)?.at === message.timestamp) return false;
		const result = message.role === "toolResult";
		if (!result && message.role !== "assistant" && !isQuestion(entry)) return false;
		if (saidIn(message).length < least) return false;
		if (olderThanMinutes !== undefined && message.timestamp > now - olderThanMinutes * 60_000) return false;
		return ids ? ids.includes(entry.id) : messages ? !result && entry.id < recentFrom(state) : result;
	}).map(({ id }) => id);
	return { ids: taken, left: (ids ?? []).filter((id) => !taken.includes(id)) };
}

/** What a message says. Its own thinking in a message of the user makes some models refuse. */
export function textIn({ content }: Pick<Message, "content">) {
	if (typeof content === "string") return content;
	const parts = content.flatMap((part) => {
		if (part.type === "thinking") return [];
		if (part.type === "toolCall") return `call ${part.name} ${JSON.stringify(part.arguments)}`;
		return part.type === "text" ? part.text : "[image]";
	});
	return parts.join("\n");
}
/** What a message says, and its images. */
export function splitOf({ content }: Message) {
	const parts = typeof content === "string" ? [{ type: "text" as const, text: content }] : content;
	return { text: textIn({ content: parts.filter(({ type }) => type !== "image") as never }), images: parts.filter((part) => part.type === "image") };
}
/** The start of a message on 1 line, without Roam's tag with the name of the person. */
export function lineOf(message: Message, most: number) {
	const text = textIn(message).replace(/<sender [^>]*\/>/, "").replace(/\s+/g, " ").trim();
	return text.slice(0, border(text, most));
}
const nameOf = (message: Message) => (message.role === "toolResult" ? message.toolName : message.role);
export const byUser = (text: string, timestamp: number, images: ReturnType<typeof splitOf>["images"] = []): Message => ({ role: "user", content: [{ type: "text", text }, ...images], timestamp });

const note = (briefing?: string) => `<acm-context>
acm manages this context: old tool results become stubs, earlier parts can be slid away.
Nothing is lost: acm_recall({"query":"key words"}) searches this and older sessions,
acm_recall({"id":N}) reads 1 entry. Do not guess content that you do not see.
${briefing ? `${briefing.replace(/<(?=\/?acm-context)/g, "&lt;")}\n` : ""}</acm-context>`;

/** The place after the system messages. */
function startOf(messages: readonly Message[]) {
	const first = messages.findIndex(({ role }) => role !== "system");
	return first === -1 ? messages.length : first;
}

/** Roam's request if acm has a fault: the model tells the user. */
export const faulty = (messages: readonly Message[], error: unknown) =>
	messages.toSpliced(startOf(messages), 0, byUser(`[acm] Fault: ${`${error}`.split("\n")[0]}. This request has no pins, stubs or notes. Tell the user.`, 0));

/** The request for `messages` of Roam. Without `limits` the model has no tool for the rest of a text, so only the pins come to it. */
export function view(messages: readonly Message[], state: State, limits?: Limits): Row[] {
	const live = [...state.pins].filter(([, { at, message }]) => message?.timestamp === at);
	const pinned = new Set(live.map(([id]) => id));
	const carried = [...state.summaries, ...state.asked].map(({ id, model }) => [id, model[0]] as const);
	const whole = new Set([...pinned, ...carried.map(([id]) => id)]);
	const recent = recentFrom(state);
	const { ephemeralTools = [], clearMinChars = CLEAR_MIN } = limits ?? {};
	/** An old or cleared text. A pin wins, and the view needs what it carries. */
	const gone = (message: Message, id: number, once: boolean) => {
		if (whole.has(id) || state.clears.has(id)) return !whole.has(id);
		if (message.role !== "toolResult") return false;
		return once ? id < (state.latest.at(-1)?.id ?? 0) : id < recent && saidIn(message).length >= clearMinChars;
	};
	const row = (message: Message, id?: number, args?: object): Row => {
		const shown = isCommand(message) ? byUser(ASK, message.timestamp) : honest(message, state);
		if (!limits || id === undefined) return { message: shown, id, pin: id !== undefined && pinned.has(id) };
		const now = id < recent ? withoutThinking(shown) : shown;
		const once = message.role === "toolResult" && ephemeralTools.includes(message.toolName);
		return { message: (gone(message, id, once) && stub(now, id, args, once)) || shorten(now, id, limits), id, pin: pinned.has(id) };
	};

	// Messages that Roam placed together have 1 time. The context is the end of the history, so their ids go from the end.
	const seen = new Map<string, number>();
	const known = messages.toReversed().map((message) => {
		const nth = (seen.get(keyOf(message)) ?? 0) + 1;
		seen.set(keyOf(message), nth);
		return state.ids.get(keyOf(message))?.at(-nth);
	}).reverse();
	// Forward, so that a result has the newest call before it, not a later one with the same id.
	const args = new Map<string, object>();
	const rows = messages.map((message, at) => {
		if (message.role === "assistant") for (const part of message.content) if (part.type === "toolCall") args.set(part.id, part.arguments);
		return row(message, known[at], message.role === "toolResult" ? args.get(message.toolCallId) : undefined);
	});

	const kept = new Set(rows.map(({ id }) => id));
	// A pin of a carried message comes later here, so it wins.
	const front = new Map([...carried, ...live.map(([id, { message }]) => [id, message as Message] as const)]);
	const away = [...front].filter(([id]) => !kept.has(id)).sort(([a], [b]) => a - b).map(([id, message]) => {
		const { message: shown, pin } = row(message, id);
		const { text, images } = splitOf(shown);
		return { id, pin, message: byUser(`[${pin ? "pinned" : "carried"}:${id} ${nameOf(shown)}]\n${text}`, message.timestamp, images) };
	});
	rows.splice(startOf(messages), 0, ...(limits ? [{ message: byUser(note(state.briefing), 0) }] : []), ...away);
	return rows;
}

/** The text of `acm_map`. `window`: the most tokens of the model. An answer before `cut` had the size of the request before the cut. */
export function mapText(rows: readonly Row[], window?: number, slide?: number, cut = 0) {
	const { id = 0, message } = rows.findLast(({ message }) => message.role === "assistant") ?? {};
	const tokens = id < cut ? undefined : (message as { usage?: { totalTokens: number } } | undefined)?.usage?.totalTokens;
	const k = (count: number) => `${Math.round(count / 1000)}k`;
	const size = tokens && window ? `${k(tokens)} of ${k(window)} (${Math.round((100 * tokens) / window)} %)` : "unknown";
	const lines = rows.map(({ message, id, pin }) => ({ id, pin, name: nameOf(message), text: lineOf(message, 80) }));
	const cleared = lines.filter(({ text }) => /^\[(cleared|compacted): /.test(text)).length;
	const start = `Context: ${size}. Pins: ${lines.filter(({ pin }) => pin).length}. Cleared: ${cleared}. Slide: ${slide ? `before ${slide}` : "none"}.`;
	return [start, ...lines.map(({ id, pin, name, text }) => [id ?? "-", name, ...(pin ? ["pin"] : []), text].join(" | "))].join("\n");
}
