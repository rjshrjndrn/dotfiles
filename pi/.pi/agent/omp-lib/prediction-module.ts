/**
 * OMP module: after each normal turn, a small model guesses the user's next message
 * (port of oh-my-pi composer predictions). It is a separate request, so the main
 * session's prompt cache is not touched. The logic is in prediction.ts.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { lastReply, PredictionController, shouldRequest, textOf } from "./prediction.ts";

export const PREDICTION_MODEL = { provider: "anthropic", id: "claude-haiku-5-5" };
const TIMEOUT_MS = 15_000;
const MAX_TOKENS = 100;
const CLEAR_ON = ["agent_start", "session_start", "session_tree", "session_compact", "session_shutdown"] as const;

export interface PredictionView {
	/** The prediction for the current turn, or undefined. */
	text(): string | undefined;
	/** Called when the prediction changes (the input box repaints). */
	onChange(fn: () => void): void;
}

const lastMessageId = (entries: readonly any[]): string | undefined => entries.findLast((e) => e?.type === "message")?.id;

export function predictionModule(pi: ExtensionAPI, env: Record<string, string | undefined> = process.env): PredictionView | undefined {
	if (env.PI_SUBAGENT) return undefined; // a child has no input box
	let key: string | undefined;
	let repaint = () => {};
	// Set at each request: the registry and model of the session that asked.
	let call: { registry: any; model: any } | undefined;
	const controller = new PredictionController({
		timeoutMs: TIMEOUT_MS,
		// No reasoning option: a thinking model spends the token cap on thinking (F30).
		predict: async (request, signal) => textOf(await call!.registry.streamSimple(call!.model, request, { maxTokens: MAX_TOKENS, signal }).result()),
		onChange: () => repaint(),
	});

	pi.on("agent_settled", (event, ctx) => {
		if (ctx.mode !== "tui" || !ctx.hasUI) return;
		const state = { aborted: event.aborted, editorText: ctx.ui.getEditorText(), idle: ctx.isIdle(), hasPending: ctx.hasPendingMessages() };
		if (!shouldRequest(state)) return;
		const entries = ctx.sessionManager.getBranch() as any[];
		const reply = lastReply(entries);
		const id = lastMessageId(entries);
		const model = ctx.modelRegistry.find(PREDICTION_MODEL.provider, PREDICTION_MODEL.id);
		if (!reply || !id || !model) return;
		call = { registry: ctx.modelRegistry, model };
		key = id;
		controller.request(id, reply); // not awaited: pi awaits this handler
	});
	for (const event of CLEAR_ON) pi.on(event as any, () => controller.cancel());

	return {
		text: () => (key ? controller.text(key) : undefined),
		onChange: (fn) => {
			repaint = fn;
		},
	};
}
