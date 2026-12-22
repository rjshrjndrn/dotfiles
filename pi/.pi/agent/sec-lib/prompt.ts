// /sec masked prompt for ctx.ui.custom. pi-tui Input does the editing
// (paste, keys, undo); render shows dots, never the value.

import { Input, truncateToWidth, type Component } from "@earendil-works/pi-tui";
import { MIN_FORM } from "./redact.ts";

export class SecretPrompt implements Component {
	private readonly input = new Input();
	private error = "";

	constructor(
		private readonly title: string,
		private readonly done: (value: string | undefined) => void,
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

	handleInput(data: string): void {
		this.error = "";
		this.input.handleInput(data);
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
