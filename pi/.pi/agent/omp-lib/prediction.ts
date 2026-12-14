/** OMP prediction: pure logic for the next-message ghost text (no SDK, no terminal). */

export const SKIP_REPLY = "NO_PREDICTION";
const MAX_LENGTH = 500;
const TAGS = /<\/?composer-prediction>/g;
const QUOTE_PAIRS: Record<string, string> = { '"': '"', "'": "'", "`": "`", "\u201c": "\u201d" };
const CONTROL = /[\x00-\x1f\x7f-\x9f]/g;

/** Remove one wrapping quote pair; not when the inner text has the same quotes (`"yes" or "no"`). */
function unquote(text: string): string {
	const close = QUOTE_PAIRS[text[0]];
	if (!close || text.length < 2 || text.at(-1) !== close) return text;
	const inner = text.slice(1, -1);
	return inner.includes(text[0]) || inner.includes(close) ? text : inner.trim();
}

/** The one line the input box shows for a model reply, or undefined when there is nothing to show. */
export function parsePrediction(reply: string): string | undefined {
	const text = unquote(reply.replace(CONTROL, " ").replace(TAGS, " ").replace(/\s+/g, " ").trim());
	if (!text || text.includes(SKIP_REPLY) || text.length > MAX_LENGTH) return undefined;
	return text;
}

/** Fixed system-prompt rule (O17). Do not make it dynamic: a changed prompt breaks the cache. */
export const NEXT_RULE = `

# Next-message suggestion
At the very end of your FINAL reply of a turn (a reply with no tool calls), add one line:
<next>MESSAGE</next>
MESSAGE is the message the user will most likely send next, written as the user (their voice, under 20 words). If you recommended an option, MESSAGE picks it (for example "go with O1"). If you have no confident guess, write <next></next>. Never add this line to a reply that contains tool calls.`;

// One tag at the very end only; its text cannot hold another open tag (F70: a prose mention cut the reply).
const NEXT_TAG = /\s*<next>((?:(?!<next>)[\s\S])*?)<\/next>\s*$/;

/** The reply without its end <next> tag, and the ghost line from that tag (O17). Other text never changes. */
export function extractNext(text: string): { clean: string; next: string | undefined } {
	const tag = NEXT_TAG.exec(text);
	if (!tag) return { clean: text, next: undefined };
	return { clean: text.slice(0, tag.index), next: parsePrediction(tag[1]) };
}

export interface RequestState {
	aborted: boolean;
	editorText: string;
	idle: boolean;
	hasPending: boolean;
}

/** Ask for a prediction only after a normal turn, with an empty input box (a space counts as text). */
export function shouldRequest(s: RequestState): boolean {
	return !s.aborted && s.editorText === "" && s.idle && !s.hasPending;
}
