// The view of acm: which messages 1 request shows. Nothing here reads or writes; acm.ts does.
import type { HookApi } from "@earendil-works/pi-roam/v1/worker";
import { extPlugin } from "../plugin.ts";

export type Message = NonNullable<NonNullable<Awaited<ReturnType<HookApi["entry"]>>>["model"]>[number];
/** The parts of an entry of Roam that acm uses. */
export type Entry = { readonly id: number; readonly kind: string; readonly head?: number; readonly data?: unknown; readonly model?: readonly Message[] };
export type Limits = { cacheTools: string[]; cacheMinChars: number; previewChars: number };
/** `at`: the time of the pinned message. `message`: what the entry with this id has. In a copy of a session that can be another one. */
export type Pin = { at: number; message?: Message };
/** An entry with a message of the role `user`. */
type FromUser = Entry & { readonly model: readonly [Message, ...Message[]] };
/**
 * `last`: the newest entry that is in the state. `ids`: the entries of each message key, the oldest first. `slide`: the first entry after the cut.
 * `landed`: the calls of `acm_slide` with an entry. `question`: the newest one. `asked`: the newest one at the newest cut.
 * `summary`: the newest cut, if Roam made it. `summaries`: those that a slide replaced.
 */
export type State = {
	last: number;
	ids: Map<string, number[]>;
	pins: Map<number, Pin>;
	briefing?: string;
	slide?: number;
	landed: Set<string>;
	question?: FromUser;
	asked?: FromUser;
	summary?: FromUser;
	summaries: FromUser[];
};
/** 1 message of a request. No `id`: it has no entry. */
export type Row = { message: Message; id?: number; pin?: boolean };
type Result = Extract<Message, { role: "toolResult" }>;

/** The start of the kind of each entry of acm. */
export const KIND = `${extPlugin.id("acm")}.`;

/** A provider can use the id of a call again, so the time is a part of the key. */
const keyOf = (message: Message) => `${message.role} ${message.timestamp} ${message.role === "toolResult" ? message.toolCallId : ""}`;

const isFromUser = (entry: Entry): entry is FromUser => entry.model?.[0]?.role === "user";
/** An input of the user, or the task of a subagent. Not a `!command`, not an ask of acm, and not the message of a cut. */
export const isQuestion = (entry: Entry): entry is FromUser => isFromUser(entry) && entry.head === undefined && !entry.kind.startsWith("roamtui.ext.");

/** Puts the entries of a branch, the oldest first, into its state. */
export function fold(history: readonly Entry[], state: State = { last: 0, ids: new Map(), pins: new Map(), landed: new Set(), summaries: [] }) {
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
		if (kind === `${KIND}briefing`) state.briefing ??= (data as { text: string }).text;
		if (isQuestion(entry)) state.question = entry;
		if (head === undefined) continue;
		state.asked = state.question;
		const own = kind === `${KIND}slide`;
		if (own) {
			state.slide = head;
			state.landed.add((data as { call: string }).call);
			if (state.summary) state.summaries.push(state.summary);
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
/** The start of a message on 1 line, without Roam's tag with the name of the person. */
export function lineOf(message: Message, most: number) {
	const text = textIn(message).replace(/<sender [^>]*\/>/, "").replace(/\s+/g, " ").trim();
	return text.slice(0, border(text, most));
}
const nameOf = (message: Message) => (message.role === "toolResult" ? message.toolName : message.role);
const byUser = (text: string, timestamp: number): Message => ({ role: "user", content: [{ type: "text", text }], timestamp });

const note = (briefing?: string) => `<acm-context>
acm manages this context: old tool results become stubs, earlier parts can be slid away.
Nothing is lost: acm_recall({"query":"key words"}) searches this and older sessions,
acm_recall({"id":N}) reads 1 entry. Do not guess content that you do not see.
${briefing ? `${briefing}\n` : ""}</acm-context>`;

/** The request for `messages` of Roam. Without `limits` the model has no tool for the rest of a text, so only the pins come to it. */
export function view(messages: readonly Message[], state: State, limits?: Limits): Row[] {
	const live = [...state.pins].filter(([, { at, message }]) => message?.timestamp === at);
	const pinned = new Set(live.map(([id]) => id));
	const row = (message: Message, id?: number): Row => ({ message: honest(limits ? shorten(message, id, limits) : message, state), id, pin: id !== undefined && pinned.has(id) });

	// Messages that Roam placed together have 1 time. The context is the end of the history, so their ids go from the end.
	const seen = new Map<string, number>();
	const rows = messages.toReversed().map((message) => {
		const nth = (seen.get(keyOf(message)) ?? 0) + 1;
		seen.set(keyOf(message), nth);
		return row(message, state.ids.get(keyOf(message))?.at(-nth));
	}).reverse();

	const kept = new Set(rows.map(({ id }) => id));
	const carried = [...state.summaries, ...(state.asked ? [state.asked] : [])].map(({ id, model }) => [id, model[0]] as const);
	// A pin of a carried message comes later here, so it wins.
	const front = new Map([...carried, ...live.map(([id, { message }]) => [id, message as Message] as const)]);
	const away = [...front].filter(([id]) => !kept.has(id)).sort(([a], [b]) => a - b).map(([id, message]) => {
		const { message: shown, pin } = row(message, id);
		return { id, pin, message: byUser(`[${pin ? "pinned" : "carried"}:${id} ${nameOf(shown)}]\n${textIn(shown)}`, message.timestamp) };
	});
	const first = rows.findIndex(({ message }) => message.role !== "system");
	rows.splice(first === -1 ? rows.length : first, 0, ...(limits ? [{ message: byUser(note(state.briefing), 0) }] : []), ...away);
	return rows;
}

/** The text of `acm_map`. `window`: the most tokens of the model. */
export function mapText(rows: readonly Row[], window?: number, slide?: number) {
	const used = rows.findLast(({ message }) => message.role === "assistant")?.message as { usage?: { totalTokens: number } } | undefined;
	const tokens = used?.usage?.totalTokens;
	const k = (count: number) => `${Math.round(count / 1000)}k`;
	const size = tokens && window ? `${k(tokens)} of ${k(window)} (${Math.round((100 * tokens) / window)} %)` : "unknown";
	const lines = rows.map(({ message, id, pin }) => ({ id, pin, name: nameOf(message), text: lineOf(message, 80) }));
	const cleared = lines.filter(({ text }) => /^\[(cleared|compacted): /.test(text)).length;
	const start = `Context: ${size}. Pins: ${lines.filter(({ pin }) => pin).length}. Cleared: ${cleared}. Slide: ${slide ? `before ${slide}` : "none"}.`;
	return [start, ...lines.map(({ id, pin, name, text }) => [id ?? "-", name, ...(pin ? ["pin"] : []), text].join(" | "))].join("\n");
}
