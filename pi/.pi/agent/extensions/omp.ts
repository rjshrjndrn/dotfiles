/**
 * OMP: features ported from oh-my-pi, one function per module.
 *
 * intent: the model writes a short "i" field in each tool call; the TUI shows
 * it as the row header. TUI only (headless/subagent runs skip it). PI_NO_INTENT=1 disables.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Container, Text } from "@earendil-works/pi-tui";
import { injectIntent, intentRenderer, skipTools } from "../omp-lib/intent.ts";

export default function omp(pi: ExtensionAPI) {
	intent(pi);
}

function intent(pi: ExtensionAPI) {
	pi.on("before_provider_request", (event, ctx) => {
		if (ctx.mode !== "tui" || process.env.PI_NO_INTENT === "1") return;
		return injectIntent(event.payload, skipTools(pi.getAllTools()));
	});
	// Always strip: resumed history can hold "i" even when injection is off.
	pi.on("tool_call", (event) => {
		if (event.input && "i" in event.input) delete (event.input as Record<string, unknown>).i;
	});
	pi.registerToolRenderer((toolName, next) => intentRenderer(toolName, next(), { Text, Container }));
}
