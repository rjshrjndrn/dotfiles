/**
 * OMP: features ported from oh-my-pi, one function per module.
 *
 * intent: the model writes a short "i" field in each tool call. The working line
 * shows the intent of the newest running call. On in the TUI and in subagent
 * children (for the parent's tree); off in other headless runs. PI_NO_INTENT=1 disables.
 *
 * compactRows: one line per tool call ("19:45:55 ✓ read <intent> 5ms"); Ctrl+O shows full cards.
 *
 * todo: the model's step list for the session, drawn above the input bar (omp-lib/todo-module.ts).
 *
 * prediction: the main agent ends its reply with a <next> tag that guesses the user's next message. It shows
 * as ghost text in the input box; Tab or Right inserts it (omp-lib/prediction-module.ts).
 *
 * graphic-render: pasted images and image paths show as thumbnails, also in tmux, and <img> lines in
 * replies draw inline from local files (omp-lib/graphic-render/). GRAPHIC_RENDER_DEBUG=1 logs loads.
 *
 * lsp: after each edit/write, new language-server diagnostics go into the tool result (omp-lib/lsp-module.ts).
 *
 * btw: /btw <q> asks the main model a side question; the answer shows above the input bar and stays out
 * of the session. alt+i sends its <inject> steer to the main agent (omp-lib/btw-module.ts).
 */
import { buildSessionContext, convertToLlm, CustomEditor, type ExtensionAPI, sessionEntryToContextMessages } from "@earendil-works/pi-coding-agent";
import { Box, Container, matchesKey, renderFakeCursor, Text, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { btwModule } from "../omp-lib/btw-module.ts";
import { CallStore, compactRow } from "../omp-lib/compact-row.ts";
import { graphicRenderModule } from "../omp-lib/graphic-render/index.ts";
import { IntentTracker, injectIntent, intentOn, skipTools } from "../omp-lib/intent.ts";
import { lspModule } from "../omp-lib/lsp-module.ts";
import { predictionModule } from "../omp-lib/prediction-module.ts";
import { todoModule } from "../omp-lib/todo-module.ts";

export default function omp(pi: ExtensionAPI) {
	intent(pi);
	compactRows(pi);
	todoModule(pi, { truncateToWidth, visibleWidth });
	const dim = (s: string) => `\x1b[2m${s}\x1b[22m`;
	predictionModule(pi, { CustomEditor, renderFakeCursor, visibleWidth, matchesKey, dim });
	lspModule(pi);
	graphicRenderModule(pi);
	btwModule(pi, { truncateToWidth, wrapTextWithAnsi, buildSessionContext, convertToLlm });
}

function compactRows(pi: ExtensionAPI) {
	const store = new CallStore();
	const ui = { Text, Container, Box, truncateToWidth, visibleWidth };
	const learn = (message: any) => {
		for (const id of store.ingest(message)) store.invalidators.get(id)?.();
	};
	// message_end too: providers that do not stream create rows at tool_execution_start.
	pi.on("message_update", (event) => learn(event.message));
	pi.on("message_end", (event) => learn(event.message));
	// /reload and resume draw rows before session_start: scan all branches, then redraw.
	pi.on("session_start", (_event, ctx) => {
		// Hidden thinking draws nothing, so a chain of calls reads as one block (pi resets this on /reload).
		if (ctx.hasUI) ctx.ui.setHiddenThinkingLabel("");
		learn({ role: "session" }); // a run never spans sessions
		// pi's own entry → message mapping: drawn entries (custom message, compaction) end a run, others (session_info) do not.
		for (const e of ctx.sessionManager.getEntries() as any[]) for (const m of sessionEntryToContextMessages(e)) learn(m);
		// Rows of a previous session (/new, /resume) are gone: drop them so their components can be freed.
		for (const [id, redraw] of store.invalidators) store.group(id) ? redraw() : store.invalidators.delete(id);
	});
	pi.registerToolRenderer((toolName, next) => {
		const ownsI = skipTools(pi.getAllTools().filter((t) => t.name === toolName)).size > 0;
		return compactRow(toolName, next(), store, ui, !ownsI);
	});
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
		if (!intentOn(ctx.mode, process.env)) return;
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
}
