/** OMP module: /btw side question to the main model, answer in a widget above the input bar. Logic is in btw.ts. */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { type BtwState, btwUser, extractInject, renderBtw, sideMessages } from "./btw.ts";

/** pi functions, passed in so the tests need no pi runtime. */
export interface BtwDeps {
	truncateToWidth(s: string, w: number): string;
	wrapTextWithAnsi(s: string, w: number): string[];
	buildSessionContext(entries: any[], leafId?: string | null): { messages: any[] };
	convertToLlm(messages: any[]): any[];
}

export function btwModule(pi: ExtensionAPI, deps: BtwDeps, env: Record<string, string | undefined> = process.env) {
	if (env.PI_SUBAGENT) return; // a child's widget would show nowhere
	let sent: any[] | undefined; // what main last sent: same prefix, so the provider cache hits
	let since: any[] = [];
	let state: BtwState | undefined;
	let abort: AbortController | undefined;
	let reply: any; // the done answer's message, replayed as is in a follow-up
	let topic: { question: string; answer: string; messages: any[] }[] = []; // finished turns
	let tui: { requestRender(): void; terminal?: { rows: number } } | undefined;
	const redraw = () => tui?.requestRender();
	const close = () => {
		abort?.abort();
		abort = undefined;
		state = undefined;
		topic = [];
		redraw();
	};

	pi.on("session_start", (_e, ctx) => {
		close();
		sent = undefined;
		since = [];
		tui = undefined;
		if (ctx.hasUI) ctx.ui.setWidget("btw", (t: any, theme: any) => {
			tui = t;
			return {
				render: (width: number) => renderBtw(state, width, theme, deps, Math.max(4, Math.floor((t.terminal?.rows ?? 40) / 2))),
				handleMouse: (e: any) => {
					if (!state || e.type !== "click" || e.button !== "left") return undefined;
					state.expanded = !state.expanded;
					return { handled: true };
				},
				invalidate() {},
			};
		});
	});
	pi.on("session_tree", () => {
		sent = undefined;
		since = [];
	});
	pi.on("context_with_system", (event: any) => {
		sent = event.messages;
		since = [];
	});
	pi.on("message_end", (event: any) => {
		since.push(event.message);
	});

	pi.registerCommand("btw", {
		description: "Ask a side question; the main agent keeps working. Ask again to follow up; /btw alone closes it; alt+i sends its steer",
		handler: async (args, ctx) => {
			const question = args.trim();
			if (!question) return close();
			abort?.abort(); // an unfinished or failed turn is dropped; a done one stays in the topic
			if (state?.status === "done" && reply) topic.push({ question: state.question, answer: state.answer, messages: [btwUser(state.question), reply] });
			reply = undefined;
			if (!ctx.model) return ctx.ui.notify("/btw: no model", "error");
			const run = new AbortController();
			abort = run;
			const s: BtwState = (state = { question, answer: "", status: "running", injectSent: false, expanded: false, earlier: [...topic] });
			const earlier = topic.flatMap((t) => t.messages);
			// No sent context yet (fresh resume): the branch already holds the messages since.
			const messages = sent
				? sideMessages(sent, deps.convertToLlm(since), question, Date.now(), earlier)
				: sideMessages(deps.convertToLlm(deps.buildSessionContext(ctx.sessionManager.getEntries(), ctx.sessionManager.getLeafId()).messages), [], question, Date.now(), earlier);
			const level = ctx.thinkingLevel === "off" ? undefined : ctx.thinkingLevel;
			const stream = ctx.modelRegistry.streamSimple(
				ctx.model,
				{ systemPrompt: sent ? undefined : ctx.getSystemPrompt(), messages },
				{ signal: run.signal, reasoning: level as any, sessionId: ctx.sessionManager.getSessionId() },
			);
			redraw();
			// Not awaited: the editor stays free while the answer streams.
			void (async () => {
				try {
					for await (const ev of stream as AsyncIterable<any>) {
						if (run.signal.aborted) return; // a newer question or /btw owns the widget
						if (ev.type === "text_delta") s.answer += ev.delta;
						else if (ev.type === "done") reply = ev.message;
						else if (ev.type === "error") Object.assign(s, { status: "error", error: ev.error?.errorMessage ?? "failed" });
						redraw();
					}
					if (s.status === "running") s.status = "done";
				} catch (e) {
					if (run.signal.aborted) return;
					Object.assign(s, { status: "error", error: e instanceof Error ? e.message : String(e) });
				}
				redraw();
			})();
		},
	});

	pi.registerShortcut("alt+i", {
		description: "Send the /btw answer's steer to the main agent",
		handler: async (ctx) => {
			const text = state?.status === "done" && !state.injectSent ? extractInject(state.answer) : undefined;
			if (!state || !text) return;
			if (ctx.isIdle()) pi.sendUserMessage(text);
			else pi.sendUserMessage(text, { deliverAs: "steer" });
			state.injectSent = true;
			redraw();
		},
	});
}
