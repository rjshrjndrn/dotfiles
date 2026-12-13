/**
 * OMP: features ported from oh-my-pi, one function per module.
 *
 * intent: the model writes a short "i" field in each tool call. The working line
 * shows the intent of the newest running call; bash rows show it as a header.
 * TUI only (headless/subagent runs skip it). PI_NO_INTENT=1 disables.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Container, Text } from "@earendil-works/pi-tui";
import { IntentTracker, injectIntent, intentRenderer, skipTools } from "../omp-lib/intent.ts";

export default function omp(pi: ExtensionAPI) {
	intent(pi);
}

function intent(pi: ExtensionAPI) {
	const tracker = new IntentTracker();
	let shown: string | undefined;
	const show = (ctx: { hasUI: boolean; ui: { setWorkingMessage(text?: string): void } }, label: string | undefined) => {
		if (!ctx.hasUI || label === shown) return;
		shown = label;
		ctx.ui.setWorkingMessage(label);
	};

	pi.on("before_provider_request", (event, ctx) => {
		if (ctx.mode !== "tui" || process.env.PI_NO_INTENT === "1") return;
		return injectIntent(event.payload, skipTools(pi.getAllTools()));
	});
	// Always strip: resumed history can hold "i" even when injection is off.
	pi.on("tool_call", (event) => {
		if (event.input && "i" in event.input) delete (event.input as Record<string, unknown>).i;
	});

	// "i" is the first property, so it streams before long args (write/edit).
	pi.on("message_update", (event, ctx) => {
		for (const c of (event.message as any)?.content ?? []) {
			if (c?.type === "toolCall" && c.arguments?.i !== undefined) show(ctx, tracker.set(c.id, c.arguments.i));
		}
	});
	pi.on("tool_execution_start", (event, ctx) => show(ctx, tracker.set(event.toolCallId, (event.args as any)?.i)));
	pi.on("tool_execution_end", (event, ctx) => show(ctx, tracker.end(event.toolCallId)));
	pi.on("turn_start", (_event, ctx) => {
		tracker.clear();
		show(ctx, undefined);
	});

	pi.registerToolRenderer((toolName, next) => (toolName === "bash" ? intentRenderer(next(), { Text, Container }) : next()));
}
