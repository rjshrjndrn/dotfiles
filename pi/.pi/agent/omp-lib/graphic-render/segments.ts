/**
 * Cuts a reply into markdown and figure segments: `<img>` / `<iframe>` lines
 * and closed ```svg fences. A line scanner, not a full markdown lexer: pi does
 * not expose `marked` to extensions. It knows fenced code, so examples in code
 * stay text. Indented code and inline code never match, because an embed line
 * must start with `<` after at most 3 spaces.
 *
 * Logic follows oh-my-pi figure-markdown.tsx (MIT).
 */
import { type Embed, parseEmbed } from "./embed.ts";

export type Segment =
	| { readonly kind: "md"; readonly text: string }
	| { readonly kind: "embed"; readonly embed: Embed }
	| { readonly kind: "svg"; readonly source: string };

export interface SplitOptions {
	readonly embeds: boolean;
	readonly svg: boolean;
}

const EMBED_LINE = /^ {0,3}<(?:img|iframe)\b/i;
const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})(.*)$/;

/** `text` split into its runs. Without figures it is one markdown segment, unchanged. */
export function splitReply(text: string, options: SplitOptions): Segment[] {
	const lines = text.split("\n");
	const segments: Segment[] = [];
	let prose: string[] = [];
	const flush = () => {
		const trimmed = prose.join("\n").replace(/^\n+/, "").trimEnd();
		if (trimmed) segments.push({ kind: "md", text: trimmed });
		prose = [];
	};

	for (let i = 0; i < lines.length; i++) {
		const line = lines[i]!;
		const open = FENCE_OPEN.exec(line);
		if (open && !(open[1]![0] === "`" && open[2]!.includes("`"))) {
			const marker = open[1]!;
			const closer = new RegExp(`^ {0,3}${marker[0] === "`" ? "`" : "~"}{${marker.length},}[ \\t]*$`);
			let end = i + 1;
			while (end < lines.length && !closer.test(lines[end]!)) end++;
			const closed = end < lines.length;
			if (closed && options.svg && open[2]!.trim().split(/\s+/)[0] === "svg") {
				flush();
				segments.push({ kind: "svg", source: lines.slice(i + 1, end).join("\n") });
			} else {
				prose.push(...lines.slice(i, closed ? end + 1 : lines.length));
			}
			i = closed ? end : lines.length;
			continue;
		}
		const embed = options.embeds && EMBED_LINE.test(line) ? parseEmbed(line) : undefined;
		if (embed) {
			flush();
			segments.push({ kind: "embed", embed });
			continue;
		}
		prose.push(line);
	}
	flush();
	return segments.some((segment) => segment.kind !== "md") ? segments : [{ kind: "md", text }];
}

/**
 * A streaming reply without the embed tag still being written on its last
 * line, so the tag does not show letter by letter before its figure.
 */
export function holdPartialEmbed(text: string): string {
	const start = text.lastIndexOf("\n") + 1;
	const line = text.slice(start);
	return EMBED_LINE.test(line) && !parseEmbed(line) ? text.slice(0, start) : text;
}
