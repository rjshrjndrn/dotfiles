/**
 * Draws figures inside assistant replies. A text block of a reply becomes a
 * column of markdown runs and figure rows; each figure row is its picture
 * (once loaded) and a caption with a link to its source.
 */
import type { Theme } from "@earendil-works/pi-coding-agent";
import {
	type Component,
	Container,
	getCapabilities,
	getCellDimensions,
	getImageDimensions,
	hyperlink,
	Image,
	Markdown,
	type MarkdownTheme,
	Spacer,
	truncateToWidth,
} from "@earendil-works/pi-tui";
import { type Embed, embedLink, figureCells } from "./embed.ts";
import { holdPartialEmbed, type Segment, splitReply } from "./segments.ts";
import type { FigureState, FigureStore } from "./store.ts";

/** A loaded picture, as pi-tui Image takes it. */
export interface Picture {
	readonly data: string;
	readonly mimeType: string;
}

/**
 * Figure rows in the order pi builds them. Only the newest `keep` rows load
 * and keep a picture: a resumed session builds every reply before its first
 * render (O34), and a long session would keep every picture in memory (O37).
 */
export class FigureOrder {
	private last = 0;

	constructor(private readonly keep: number) {}

	next(): number {
		return ++this.last;
	}

	recent(ordinal: number): boolean {
		return ordinal > this.last - this.keep;
	}
}

export interface FigureHost {
	cwd(): string;
	theme(): Theme | undefined;
	showImages(): boolean;
	/** Default picture width in cells (terminal.imageWidthCells). */
	imageColumns(): number;
	readonly store: FigureStore<Picture>;
	readonly order: FigureOrder;
	/** Loads the picture of an `<img>`; rejects with the reason it cannot. */
	load(embed: Embed): Promise<Picture>;
}

/** Image limits for a picture: its stated size, else no wider than its natural width. */
export function pictureCells(
	picture: Picture,
	size: Embed["size"],
	columns: number,
	cell: { widthPx: number; heightPx: number },
): ReturnType<typeof figureCells> {
	return figureCells(size, columns, getImageDimensions(picture.data, picture.mimeType) ?? undefined, cell);
}

/** Row identity: a row is kept while its tag stays the same. */
function figureKey(embed: Embed, cwd: string): string {
	return `${embed.kind}\0${cwd}\0${embed.src}\0${embed.size?.w ?? ""}x${embed.size?.h ?? ""}`;
}

/** Store key: the real file (no query, hash or size), so one file loads one time (F86). */
function sourceKey(embed: Embed, cwd: string): string {
	const link = embedLink(embed.src, cwd);
	return link && "file" in link ? `file\0${link.file}` : `src\0${embed.src}`;
}

class FigureRow implements Component {
	/** Kept once settled, so a full cache cannot make the row load again (R4). */
	private settled?: FigureState<Picture>;
	/** Its own Image, so 2 rows of one picture get 2 kitty ids (R7). */
	private image?: Image;

	constructor(
		readonly key: string,
		private readonly embed: Embed,
		private readonly host: FigureHost,
		private readonly pad: number,
		private readonly source = sourceKey(embed, host.cwd()),
		private readonly ordinal = host.order.next(),
	) {}

	private state(): FigureState<Picture> | { status: "older" } | undefined {
		if (this.embed.kind !== "img") return undefined; // iframe: caption only (S1)
		if (!this.host.showImages() || !getCapabilities().images) return undefined;
		if (!this.host.order.recent(this.ordinal)) {
			// Out of the window: free the picture for good (O37), also one that loaded late.
			this.settled = undefined;
			this.image = undefined;
			return { status: "older" };
		}
		if (this.settled) return this.settled;
		// The row keeps its own result too: past its limit, the store drops settled entries.
		const state = this.host.store.get(this.source, () => {
			const loading = this.host.load(this.embed);
			loading.then(
				(value) => (this.settled = { status: "ready", value }),
				(error: unknown) => (this.settled = { status: "failed", error: error instanceof Error ? error.message : String(error) }),
			);
			return loading;
		});
		if (state.status !== "pending") this.settled = state;
		return state;
	}

	render(width: number): string[] {
		const theme = this.host.theme();
		const muted = (s: string) => theme?.fg("muted", s) ?? s;
		const accent = (s: string) => theme?.fg("accent", s) ?? s;
		const indent = " ".repeat(this.pad);
		const inner = Math.max(1, width - this.pad);
		const state = this.state();

		const lines: string[] = [];
		let note = "";
		if (state?.status === "ready") {
			this.image ??= new Image(state.value.data, state.value.mimeType, { fallbackColor: muted }, {
				...pictureCells(state.value, this.embed.size, this.host.imageColumns(), getCellDimensions()),
			});
			lines.push(...this.image.render(inner).map((line) => indent + line));
		} else if (state?.status === "pending") {
			note = " (loading)";
		} else if (state?.status === "failed") {
			note = ` (couldn't load: ${state.error})`;
		} else if (state?.status === "older") {
			note = " (not loaded: older)";
		}

		const label = this.embed.label.trim() || this.embed.src;
		const link = embedLink(this.embed.src, this.host.cwd());
		const visit = link ? ` ${hyperlink(accent("[Visit]"), link.url)}` : "";
		lines.push(indent + truncateToWidth(muted(`▣ ${label}${note}`), inner - (visit ? 8 : 0)) + visit);
		return lines;
	}

	/** A cell-size or theme change: draw the picture again, with the same kitty id (R6). */
	invalidate(): void {
		this.image?.invalidate();
	}
}

/** The column that replaces one reply text block, kept per block so its parts survive streaming updates. */
const views = new WeakMap<object, Component[]>();

/**
 * The column for the text block `markdown` shows, or undefined when the text
 * has no figures (pi's own Markdown then stays).
 */
export function replyView(
	markdown: Markdown,
	streaming: boolean,
	pad: number,
	markdownTheme: MarkdownTheme,
	host: FigureHost,
): Component | undefined {
	const full = (markdown as unknown as { text: string }).text;
	const text = streaming ? holdPartialEmbed(full) : full;
	const segments: Segment[] = splitReply(text, { embeds: true, svg: false });
	if (segments.length === 1 && segments[0]!.kind === "md") {
		views.delete(markdown);
		if (text !== full) markdown.setText(text);
		return undefined;
	}

	const options = (markdown as unknown as { options?: ConstructorParameters<typeof Markdown>[5] }).options;
	const previous = views.get(markdown) ?? [];
	const parts: Component[] = [];
	const container = new Container();
	segments.forEach((segment, i) => {
		const old = previous[i];
		let part: Component;
		if (segment.kind === "md") {
			part = old instanceof Markdown ? old : new Markdown(segment.text, pad, 0, markdownTheme, undefined, options);
			(part as Markdown).setText(segment.text);
		} else if (segment.kind === "embed") {
			const key = figureKey(segment.embed, host.cwd());
			part = old instanceof FigureRow && old.key === key ? old : new FigureRow(key, segment.embed, host, pad);
		} else {
			return; // svg is off (S1): splitReply does not make this segment
		}
		parts.push(part);
		if (i > 0) container.addChild(new Spacer(1));
		container.addChild(part);
	});
	views.set(markdown, parts);
	return container;
}
