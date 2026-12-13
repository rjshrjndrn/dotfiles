/**
 * OMP: features ported from oh-my-pi, one function per module.
 *
 * intent: the model writes a short "i" field in each tool call. The working line
 * shows the intent of the newest running call; bash rows show it as a header.
 * TUI only (headless/subagent runs skip it). PI_NO_INTENT=1 disables.
 *
 * readGroup: consecutive read calls in one message draw as one "read (N)" tree row.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Box, Container, Text } from "@earendil-works/pi-tui";
import { IntentTracker, injectIntent, intentRenderer, skipTools } from "../omp-lib/intent.ts";
import { ReadGroupStore, groupedRead } from "../omp-lib/read-group.ts";

export default function omp(pi: ExtensionAPI) {
	intent(pi);
	readGroup(pi);
}

function readGroup(pi: ExtensionAPI) {
	const store = new ReadGroupStore();
	const learn = (message: any) => {
		if (message?.role !== "assistant") return;
		for (const id of store.ingest(message.content)) store.invalidators.get(id)?.();
	};
	// message_end too: providers that do not stream create rows at tool_execution_start.
	pi.on("message_update", (event) => learn(event.message));
	pi.on("message_end", (event) => learn(event.message));
	// /reload and resume draw rows before session_start: scan all branches, then redraw.
	pi.on("session_start", (_event, ctx) => {
		for (const e of ctx.sessionManager.getEntries() as any[]) if (e.type === "message") learn(e.message);
		for (const redraw of store.invalidators.values()) redraw();
	});
	pi.registerToolRenderer((toolName, next) => (toolName === "read" ? groupedRead(next(), store, { Text, Container, Box }) : next()));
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
