// /sec masked prompt for ctx.ui.custom. pi-tui Input does the editing
// (paste, keys, undo); render shows dots, never the value.

import { Input, truncateToWidth, type Component } from "@earendil-works/pi-tui";
import { MIN_FORM } from "./redact.ts";

/** pi sends Ctrl+V only to its main editor, so the prompt reads the clipboard itself. */
export type PasteKey = {
	isPasteKey: (data: string) => boolean;
	readClipboard: () => Promise<string | null>;
	requestRender: () => void;
};

export class SecretPrompt implements Component {
	private readonly input = new Input();
	private error = "";
	private closed = false;

	constructor(
		private readonly title: string,
		private readonly onDone: (value: string | undefined) => void,
		private readonly paste?: PasteKey,
	) {
		this.input.onSubmit = (raw) => {
			const value = raw.replace(/[\r\n]+$/, "");
			if (value.length < MIN_FORM) {
				this.error = `Use at least ${MIN_FORM} characters. A shorter value cannot be redacted.`;
				return;
			}
			this.done(value);
		};
		this.input.onEscape = () => this.done(undefined);
	}

	handleInput(data: string): void | Promise<void> {
		this.error = "";
		if (this.paste?.isPasteKey(data)) return this.pasteClipboard(this.paste);
		this.input.handleInput(data);
	}

	private done(value: string | undefined): void {
		this.closed = true;
		this.onDone(value);
	}

	private async pasteClipboard(p: PasteKey): Promise<void> {
		let text: string | null = null;
		try {
			text = await p.readClipboard();
		} catch {
			this.error = "Cannot read the clipboard. Use the terminal paste (Ctrl+Shift+V).";
		}
		if (this.closed) return;
		if (text) this.input.handleInput(`\x1b[200~${text}\x1b[201~`);
		else if (!this.error) this.error = "The clipboard is empty.";
		p.requestRender();
	}

	invalidate(): void {
		this.input.invalidate();
	}

	render(width: number): string[] {
		const n = this.input.getValue().replace(/[\r\n]+$/, "").length;
		const count = ` (${n})`;
		const dots = "•".repeat(Math.max(0, Math.min(n, width - 2 - count.length)));
		const lines = [this.title, `> ${dots}${count}`, this.error || "Enter to save, Esc to cancel"];
		return lines.map((l) => truncateToWidth(l, width));
	}
}
