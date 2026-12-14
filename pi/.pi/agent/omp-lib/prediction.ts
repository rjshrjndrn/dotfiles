/** OMP prediction: pure logic for the next-message ghost text (no SDK, no terminal). */

export const SKIP_REPLY = "NO_PREDICTION";
/** Characters of the last reply sent to the model: the options and the recommendation are at its end. */
export const REPLY_TAIL = 2000;

// OMP prompt (composer-prediction-user.md, one-line variant) without its skip rule:
// haiku skipped half of the backtest turns with it (F35). A wrong guess costs nothing.
const SYSTEM_PROMPT = `<composer-prediction>
Predict the user's next message in this conversation. Reply with that message only, exactly as the user would type it.
- Follow up on the latest assistant reply: approve, redirect, ask for the next step, or report a result.
- One line. No quotes, preamble, or markdown.
- Keep it short; usually under 20 words.
- The user is the person at the keyboard. Messages attributed to another agent, session, or tool are relayed, not theirs.
- Always give your best guess. If the reply asks a yes/no question, answer yes. If it recommends an option, accept it.
</composer-prediction>`;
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

const NEXT_TAG = /[ \t]*<next>([\s\S]*?)<\/next>/g;

/** The reply without its <next> tags, and the ghost line from the last tag (O17). */
export function extractNext(text: string): { clean: string; next: string | undefined } {
	const tags = [...text.matchAll(NEXT_TAG)];
	if (tags.length === 0) return { clean: text, next: undefined };
	return { clean: text.replace(NEXT_TAG, "").trimEnd(), next: parsePrediction(tags.at(-1)![1]) };
}

/** The text blocks of a message, joined. */
export const textOf = (message: any): string =>
	Array.isArray(message.content) ? message.content.filter((c: any) => c?.type === "text").map((c: any) => c.text).join("\n") : "";

/**
 * The tail of the assistant text since the user's last message, or undefined when the
 * last message is not a finished reply (Esc, error, tool use, user message) or has no text.
 */
export function lastReply(entries: readonly any[]): string | undefined {
	const messages = entries.filter((e) => e?.type === "message" && e.message).map((e) => e.message);
	const last = messages.at(-1);
	if (last?.role !== "assistant" || last.stopReason !== "stop") return undefined;
	const texts: string[] = [];
	for (let i = messages.length - 1; i >= 0 && messages[i].role !== "user"; i--) {
		if (messages[i].role === "assistant") texts.unshift(textOf(messages[i]).trim());
	}
	const text = texts.filter(Boolean).join("\n\n");
	return text ? text.slice(-REPLY_TAIL) : undefined;
}

/** The small-model request: the OMP prompt and the last reply only (O8). */
export function buildRequest(reply: string) {
	return {
		systemPrompt: SYSTEM_PROMPT,
		messages: [{ role: "user" as const, content: [{ type: "text" as const, text: `Latest assistant reply:\n${reply}` }], timestamp: Date.now() }],
	};
}

export interface RequestState {
	aborted: boolean;
	editorText: string;
	idle: boolean;
	hasPending: boolean;
}

export type Predictor = (request: ReturnType<typeof buildRequest>, signal: AbortSignal) => Promise<string>;

export interface ControllerOptions {
	timeoutMs: number;
	/** Called when the shown text changes (the input box repaints). */
	onChange?: () => void;
}

/** One prediction at a time: a reply that arrives after a newer request, cancel() or a timeout shows nothing. */
export class PredictionController {
	#shown: string | undefined;
	#running: AbortController | undefined;

	private readonly opts: ControllerOptions;

	constructor(opts: ControllerOptions) {
		this.opts = opts;
	}

	request(reply: string, predict: Predictor): void {
		this.cancel();
		const run = new AbortController();
		this.#running = run;
		const timer = setTimeout(() => run.abort(), this.opts.timeoutMs);
		predict(buildRequest(reply), run.signal)
			.then((raw) => {
				if (run.signal.aborted || this.#running !== run) return;
				const text = parsePrediction(raw);
				if (text) this.#set(text);
			})
			.catch(() => {}) // no ghost is the failure mode
			.finally(() => {
				clearTimeout(timer);
				if (this.#running === run) this.#running = undefined;
			});
	}

	cancel(): void {
		this.#running?.abort();
		this.#running = undefined;
		if (this.#shown) this.#set(undefined);
	}

	/** The shown prediction, or undefined. */
	text(): string | undefined {
		return this.#shown;
	}

	#set(shown: string | undefined): void {
		this.#shown = shown;
		this.opts.onChange?.();
	}
}

/** Ask for a prediction only after a normal turn, with an empty input box (a space counts as text). */
export function shouldRequest(s: RequestState): boolean {
	return !s.aborted && s.editorText === "" && s.idle && !s.hasPending;
}
