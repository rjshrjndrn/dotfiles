// One-line footer: context tokens and %, tok/s of the last reply, model and
// thinking level. The folder, branch and session name go into the editor top
// border. Based on Omarchy's pi footer (MIT); logic is in footer-lib/footer.ts.
// The editor also has the @ fzf file search (footer-lib/fuzzy-at.ts): pi keeps
// only one editor, so this is the only extension in extensions/ that sets one.

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { FuzzyAtEditor } from "../footer-lib/fuzzy-at.ts";
import { placeLabel, renderFooter, tokensPerSecond, topBorder } from "../footer-lib/footer.ts";

export default function (pi: ExtensionAPI) {
	let firstToken: number | undefined;
	let tps: number | undefined;
	let branch: () => string | null | undefined = () => undefined;
	let requestRender = () => {};

	function install(ctx: ExtensionContext) {
		const place = () => placeLabel({
			cwd: ctx.sessionManager.getCwd(),
			home: process.env.HOME,
			branch: branch(),
			sessionName: ctx.sessionManager.getSessionName(),
		});

		class PlaceEditor extends FuzzyAtEditor {
			renderTopBorder(width: number, hiddenLineCount: number): string {
				return topBorder(width, place(), (w) => super.renderTopBorder(w, hiddenLineCount), (s) => this.borderColor(s));
			}
		}
		ctx.ui.setEditorComponent((tui, theme, keybindings) => new PlaceEditor(tui, theme, keybindings, { embedWorkingStatus: true }));

		ctx.ui.setFooter((tui, theme, footerData) => {
			requestRender = () => tui.requestRender();
			branch = () => footerData.getGitBranch();
			const unsubscribe = footerData.onBranchChange(requestRender);
			return {
				dispose: unsubscribe,
				invalidate() {},
				render: (width: number) => renderFooter({
					context: ctx.getContextUsage(),
					tps,
					model: ctx.model,
					thinkingLevel: pi.getThinkingLevel(),
					providerCount: footerData.getAvailableProviderCount(),
					statuses: footerData.getExtensionStatuses(),
				}, width, (color, text) => theme.fg(color, text)),
			};
		});
	}

	pi.on("session_start", async (_event, ctx) => {
		if (ctx.hasUI) install(ctx);
	});

	pi.on("message_start", async (event) => {
		if (event.message.role === "assistant") firstToken = undefined;
	});

	pi.on("message_update", async () => {
		firstToken ??= performance.now();
	});

	pi.on("message_end", async (event) => {
		const message = event.message;
		if (message.role !== "assistant" || firstToken === undefined) return;
		if (message.stopReason === "error" || message.stopReason === "aborted") return;
		const next = tokensPerSecond((performance.now() - firstToken) / 1000, message.usage?.output ?? 0);
		if (next === undefined) return;
		tps = next;
		requestRender();
	});
}
