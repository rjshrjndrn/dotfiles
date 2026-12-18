// Pure parts of the one-line footer. Based on Omarchy's pi footer
// (default/agents/pi/extensions/footer.ts, MIT), kept here so macOS has it too.

import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

export type FooterColor = "dim" | "warning" | "error";

export interface FooterState {
	context?: { tokens: number | null; percent: number | null };
	tps?: number;
	model?: { id: string; provider: string; reasoning?: boolean };
	thinkingLevel: string;
	providerCount: number;
	statuses: Iterable<[string, string]>;
}

export function formatTokens(count: number): string {
	if (count < 1000) return `${count}`;
	if (count < 10_000) return `${(count / 1000).toFixed(1)}K`;
	if (count < 1_000_000) return `${Math.round(count / 1000)}K`;
	return `${(count / 1_000_000).toFixed(1)}M`;
}

export function renderFooter(state: FooterState, width: number, fg: (color: FooterColor, text: string) => string): string[] {
	const dim = (text: string) => fg("dim", text);

	const stats: string[] = [];
	const percent = state.context?.percent ?? 0;
	if (state.context?.tokens) stats.push(`${formatTokens(state.context.tokens)} (${percent.toFixed(1)}%)`);
	if (state.tps !== undefined) stats.push(`${Math.round(state.tps)} tok/s`);
	const color: FooterColor = percent > 90 ? "error" : percent > 70 ? "warning" : "dim";
	const left = fg(color, stats.join(" • "));

	let model = state.model?.id ?? "no-model";
	if (state.model?.reasoning) model += state.thinkingLevel === "off" ? " • thinking off" : ` • ${state.thinkingLevel}`;
	if (state.model && state.providerCount > 1) {
		const withProvider = `(${state.model.provider}) ${model}`;
		if (visibleWidth(left) + 2 + visibleWidth(withProvider) <= width) model = withProvider;
	}
	const room = width - visibleWidth(left) - 2;
	const right = room > 0 ? truncateToWidth(model, room, "") : "";
	const gap = " ".repeat(Math.max(0, width - visibleWidth(left) - visibleWidth(right)));

	const lines = [truncateToWidth(left + dim(gap + right), width)];
	const statuses = [...state.statuses].sort(([a], [b]) => a.localeCompare(b));
	if (statuses.length) lines.push(truncateToWidth(statuses.map(([, text]) => text).join(" "), width, dim("...")));
	return lines;
}

export function placeLabel(p: { cwd: string; home?: string; branch?: string | null; sessionName?: string }): string {
	let text = p.cwd.replace(p.home ?? "\0", "~");
	if (p.branch) text += ` (${p.branch})`;
	if (p.sessionName) text += ` • ${p.sessionName}`;
	return text;
}

/** The editor top border with the place on the right; the plain border when less than 20 columns stay. */
export function topBorder(width: number, place: string, base: (width: number) => string, color: (s: string) => string): string {
	const label = ` ${place} `;
	const rest = width - visibleWidth(label) - 1;
	if (rest < 20) return base(width);
	return base(rest) + color(`${label}─`);
}

/** Output speed of a reply. Undefined for replies under 0.25 s or without output tokens. */
export function tokensPerSecond(seconds: number, outputTokens: number): number | undefined {
	if (seconds < 0.25 || outputTokens < 1) return undefined;
	return outputTokens / seconds;
}
