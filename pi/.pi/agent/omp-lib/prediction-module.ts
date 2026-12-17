/**
 * OMP module: after each normal turn, the input box shows a guess of the user's next
 * message (idea from oh-my-pi composer predictions). The main agent writes the guess
 * in a <next> tag at the end of its reply (O17); message_end removes the tag from the
 * history. No extra request. The logic is in prediction.ts.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { extractNext, NEXT_RULE, shouldRequest } from "./prediction.ts";
import { type GhostDeps, withGhost } from "./prediction-ghost.ts";

const CLEAR_ON = ["agent_start", "session_start", "session_tree", "session_compact", "session_shutdown"] as const;

export interface PredictionView {
	/** The prediction for the current turn, or undefined. */
	text(): string | undefined;
}

/** pi's default editor class and the pi-tui helpers (passed in, so the tests need no terminal). */
export interface PredictionDeps extends GhostDeps {
	CustomEditor: new (tui: any, theme: any, keybindings: any) => any;
}

export function predictionModule(
	pi: ExtensionAPI,
	deps: PredictionDeps,
	env: Record<string, string | undefined> = process.env,
): PredictionView | undefined {
	if (env.PI_SUBAGENT) return undefined; // a child has no input box
	let repaint = () => {};
	let held: string | undefined; // tag text of this turn, shown when the turn settles
	let shown: string | undefined;
	const show = (next: string | undefined) => {
		if (next === shown) return;
		shown = next;
		repaint();
	};
	const text = () => shown;

	// Wrap the editor another extension set (omarchy footer today), not replace it (Fable F7).
	// Checked again after each turn: an extension that sets its editor later drops the ghost.
	let ours: unknown;
	const installGhost = (ctx: any) => {
		const prev = ctx.ui.getEditorComponent();
		if (prev && prev === ours) return;
		const factory = (tui: any, theme: any, keybindings: any) => {
			repaint = () => tui.requestRender();
			const editor = prev ? prev(tui, theme, keybindings) : new deps.CustomEditor(tui, theme, keybindings);
			return withGhost(editor, text, deps);
		};
		ours = factory;
		ctx.ui.setEditorComponent(factory);
	};
	const inTui = (ctx: any) => ctx.mode === "tui" && ctx.hasUI;
	pi.on("session_start", (_event, ctx) => {
		if (inTui(ctx)) installGhost(ctx);
	});

	// O17: the main agent writes the guess in a <next> tag. The rule text is fixed (cache).
	// A section, not a returned systemPrompt: pi treats that as a forced prompt and drops
	// the edits of later handlers, such as skill-filter (spec: model/PromptChain.tla).
	pi.on("before_agent_start", (event, ctx) => {
		if (!inTui(ctx)) return;
		const opts = event.systemPromptOptions;
		opts.sections = { ...opts.sections, next_message: NEXT_RULE.trim() };
	});

	// Remove the tag in every mode, so the history never holds it (same prefix next turn).
	pi.on("message_end", (event) => {
		const m: any = event.message;
		if (m.role !== "assistant" || !Array.isArray(m.content)) return;
		held = undefined; // the last reply of the turn decides
		const at = m.content.findLastIndex((block: any) => block?.type === "text");
		if (at < 0) return;
		const { clean, next } = extractNext(m.content[at].text);
		if (clean === m.content[at].text) return;
		held = next;
		const content = m.content.map((block: any, i: number) => (i === at ? { ...block, text: clean } : block));
		return { message: { ...m, content } };
	});

	pi.on("agent_settled", (event, ctx) => {
		if (!inTui(ctx)) return;
		installGhost(ctx);
		const state = { aborted: event.aborted, editorText: ctx.ui.getEditorText(), idle: ctx.isIdle(), hasPending: ctx.hasPendingMessages() };
		if (shouldRequest(state)) show(held);
	});
	for (const event of CLEAR_ON)
		pi.on(event as any, () => {
			held = undefined;
			show(undefined);
		});

	return { text };
}
