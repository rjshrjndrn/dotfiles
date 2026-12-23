/** /btw pure parts: the side prompt, its context, the draft steer, and the widget lines. Ported from oh-my-pi btw-turn.ts and btw-user.md. */

type Msg = { role: string; content?: any; toolCallId?: string };

export function btwPrompt(question: string): string {
	return `<btw>
Ephemeral side question for the current interactive session.
Answer briefly and directly from the conversation context already provided.
Do NOT call tools. NEVER ask follow-up questions.
Steer decision: does this message ask to do or change something in the work, state a correction, preference, or constraint it MUST account for, or ask for a steering instruction?
- No (status question, explanation, brainstorming, chit-chat): write NO \`<inject>\` block; answer directly.
- Yes: write ONE \`<inject>…</inject>\` block after a brief answer so the user can choose to send it as a steer (NEVER claim it was already sent).
Authoring the \`<inject>\` block (NEVER echo raw, vague, or conversational user phrasing verbatim):
- Rewrite as a clear, concrete, standalone imperative instruction addressed directly to the working agent.
- Ground references in conversation context: replace pronouns/shorthand with exact files, symbols, or behaviors already known in context.
- Preserve the user's exact intent and scope: NEVER drop constraints or invent unrequested work.
Exact form: plain text inside the tags; NEVER quote markers, bullets, or code fences around or inside the block, and NEVER write \`<inject>\` anywhere else.
Question:
${question}
</btw>`;
}

/** The side request: what main last sent, the messages since, earlier btw turns, the question. A tool call without all its results is cut (providers reject it). */
export function sideMessages<M extends Msg>(sent: M[], since: M[], question: string, timestamp: number, earlier: M[] = []): M[] {
	const all = [...sent, ...since];
	const done = new Set(all.filter((m) => m.role === "toolResult").map((m) => m.toolCallId));
	const open = all.findIndex((m) => m.role === "assistant" && Array.isArray(m.content) && m.content.some((c: any) => c.type === "toolCall" && !done.has(c.id)));
	const kept = open === -1 ? all : all.slice(0, open);
	return [...kept, ...earlier, btwUser(question, timestamp) as unknown as M];
}

export function btwUser(question: string, timestamp = Date.now()) {
	return { role: "user" as const, content: [{ type: "text" as const, text: btwPrompt(question) }], timestamp };
}

export function extractInject(answer: string): string | undefined {
	const blocks = [...answer.matchAll(/<inject>([\s\S]*?)<\/inject>/g)];
	return blocks.at(-1)?.[1].trim();
}

export interface BtwState {
	question: string;
	answer: string;
	status: "running" | "done" | "error";
	error?: string;
	injectSent: boolean;
	expanded: boolean;
	/** Finished turns of this topic, oldest first. */
	earlier?: { question: string; answer: string }[];
}
type Theme = { fg(color: string, s: string): string; bold(s: string): string };
type Measure = { truncateToWidth(s: string, w: number): string; wrapTextWithAnsi(s: string, w: number): string[] };

/** Widget lines: header, body (capped at maxRows: tail while running, head when done), hint. */
export function renderBtw(s: BtwState | undefined, width: number, theme: Theme, m: Measure, maxRows: number): string[] {
	if (!s) return [];
	const head0 = (q: string) => m.truncateToWidth(` ${theme.bold(theme.fg("accent", "BTW"))} ${q}`, width);
	const earlier = (s.earlier ?? []).flatMap((t) => (s.expanded ? [head0(t.question), ...answerLines(t.answer, width, m)] : [head0(t.question)]));
	const mark = s.status === "running" ? " …" : s.status === "error" ? " ✗" : "";
	const head = head0(`${s.question}${mark}`);
	let body = s.status === "error" ? answerLines(`error: ${s.error}`, width, m) : answerLines(s.answer, width, m);
	const room = Math.max(1, maxRows - 2);
	if (!s.expanded && body.length > room) {
		const cut = body.length - room + 1;
		body = s.status === "running"
			? [theme.fg("dim", ` … ${cut} lines above`), ...body.slice(cut)]
			: [...body.slice(0, room - 1), theme.fg("dim", ` … ${cut} more lines (click)`)];
	}
	const steer = s.status === "done" && extractInject(s.answer) ? (s.injectSent ? "steer sent · " : "alt+i steers · ") : "";
	return [...earlier, head, ...body, theme.fg("dim", ` ${steer}/btw closes`)];
}

function answerLines(answer: string, width: number, m: Measure): string[] {
	const text = answer.replace(/\s*<next>[\s\S]*?<\/next>\s*$/, "").replace(/<inject>/g, "▸ steer: ").replace(/<\/inject>/g, "");
	if (!text.trim()) return [];
	return text.split("\n").flatMap((l) => m.wrapTextWithAnsi(l, Math.max(1, width - 1))).map((l) => ` ${l}`);
}
