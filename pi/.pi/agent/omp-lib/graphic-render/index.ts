/**
 * Graphic Render Extension (was inline-images; the ids below keep that name,
 * because saved sessions hold the preview entry type)
 *
 * 1. Shows images inside tmux when the terminal outside tmux is kitty or
 *    Ghostty. pi turns images off whenever $TMUX is set. This extension turns
 *    them on and draws pi's kitty images as Unicode placeholders, with the image
 *    data sent through tmux passthrough (see kitty-tmux.ts).
 *    Needs `set -g allow-passthrough on` (or `all`) in tmux.
 * 2. Pasted images become attachments, as in omp. Ctrl+V of an image (pi
 *    writes it to /tmp/pi-clipboard-*.png) or of image files puts an
 *    `[image #N]` token in the editor and a thumbnail above the editor. On
 *    submit, the images go to the model as image content (resized as pi
 *    resizes `read` images), and a preview shows below the user message.
 *    With `images.blockImages`, the token becomes the path again.
 * 3. A user message that names an image file by path also gets that preview.
 *
 * 4. Replies: an `<img src=…>` line draws its picture inline, with a
 *    [Visit] link (figure.ts). Load failures show as a caption.
 *    GRAPHIC_RENDER_DEBUG=1 logs figure loads to /tmp/graphic-render.log.
 *
 * `terminal.images` in settings or PI_IMAGE_PROTOCOL still win over step 1.
 */

import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import type { ImageContent } from "@earendil-works/pi-ai";
import {
	AssistantMessageComponent,
	type ExtensionAPI,
	type ExtensionUIContext,
	resizeImage,
	type Theme,
} from "@earendil-works/pi-coding-agent";
import {
	type Component,
	Container,
	Editor,
	getCapabilities,
	getImageDimensions,
	Image,
	type Markdown,
	type MarkdownTheme,
	resetCapabilitiesCache,
	Text,
	truncateToWidth,
	visibleWidth,
} from "@earendil-works/pi-tui";
import {
	findImagePaths,
	type ImagePath,
	imageTokenIds,
	isOnlyImagePaths,
	layoutBlocks,
	replaceImagePaths,
	replaceImageTokens,
} from "./attachments.ts";
import { isPlaceholderTerminal, noImageTerminal, parseKittyImage, stripKittyApc } from "./kitty-tmux.ts";
import { TmuxImages } from "./tmux-images.ts";
import { type Embed, fetchSource, sniffImageMime } from "./embed.ts";
import { FigureOrder, type Picture, replyView } from "./figure.ts";
import { FigureStore } from "./store.ts";

const PREVIEW_ENTRY = "inline-images-preview";
const ATTACHMENTS_WIDGET = "inline-images-attachments";
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const THUMBNAIL_COLUMNS = 16;
const THUMBNAIL_ROWS = 6;
/** pi re-imports extensions on /reload; patch pi's shared classes one time only. */
const PATCHED = Symbol.for("inline-images.tmux-patched");
const PASTE_PATCHED = Symbol.for("inline-images.paste-patched");
/** The paste handler of the extension instance that loaded last. */
const PASTE_HOOK = Symbol.for("inline-images.paste-hook");

type PasteHook = (editor: Editor, text: string) => string;
const REPLY_PATCHED = Symbol.for("graphic-render.reply-patched");
/** The reply hook of the extension instance that loaded last. */
const REPLY_HOOK = Symbol.for("graphic-render.reply-hook");
/** The TmuxImages that the Image.render patch uses; set one time, before any /reload. */
const TMUX_IMAGES = Symbol.for("graphic-render.tmux-images");
/** Set when the stdin focus listener exists; one per process, across /reload. */
const FOCUS_LISTENER = Symbol.for("graphic-render.focus-listener");
const FOCUS_REPORTS_ON = "\x1b[?1004h";
const FOCUS_REPORTS_OFF = "\x1b[?1004l";
const FIGURE_LOAD_MS = 15_000;
/** Only the newest figure rows load and keep a picture; older ones show their caption (O34, O37). */
const RECENT_FIGURES = 3;
/** The cache holds no more pictures than the rows may keep. */
const FIGURE_CACHE = RECENT_FIGURES;

type ReplyHook = (markdown: Markdown, streaming: boolean, pad: number, theme: MarkdownTheme) => Component | undefined;
/** Shared across /reload, which loads a new instance of this module. */
const hookSlot = globalThis as typeof globalThis & {
	[PASTE_HOOK]?: PasteHook;
	[REPLY_HOOK]?: ReplyHook;
	[TMUX_IMAGES]?: TmuxImages;
	[FOCUS_LISTENER]?: true;
};

/**
 * Reads focus reports from stdin for the TmuxImages. pi-tui consumes them in
 * fullscreen mode before any onTerminalInput listener runs; a second "data"
 * listener gets the same bytes and consumes nothing. Call it after pi-tui
 * reads stdin: a "data" listener starts the flow, and earlier keys go only here.
 */
function listenForFocus(): void {
	if (!hookSlot[TMUX_IMAGES] || hookSlot[FOCUS_LISTENER]) return;
	hookSlot[FOCUS_LISTENER] = true;
	process.stdin.on("data", (chunk: Buffer | string) => hookSlot[TMUX_IMAGES]?.input(String(chunk)));
}

function debugLog(message: string): void {
	if (process.env.GRAPHIC_RENDER_DEBUG) appendFileSync("/tmp/graphic-render.log", `${new Date().toISOString()} ${message}\n`);
}

interface ReplyInternals {
	contentContainer: Container;
	markdownSlots: { kind: string; markdown: Markdown }[];
	isStreaming: boolean;
	outputPad: number;
	markdownTheme: MarkdownTheme;
}

/** After pi builds a reply, swap each text block that holds figures for a column with them. */
function hookReplies(hook: ReplyHook): void {
	hookSlot[REPLY_HOOK] = hook;
	const proto = AssistantMessageComponent.prototype as unknown as {
		updateContent(this: ReplyInternals, ...args: unknown[]): void;
		[REPLY_PATCHED]?: true;
	};
	if (proto[REPLY_PATCHED]) return;
	proto[REPLY_PATCHED] = true;
	const original = proto.updateContent;
	proto.updateContent = function (this: ReplyInternals, ...args: unknown[]) {
		original.apply(this, args);
		const current = hookSlot[REPLY_HOOK];
		if (!current) return;
		// Private fields: a pi update can rename them, so pi's own reply must stay as it is.
		try {
			const texts = new Set(this.markdownSlots.filter((slot) => slot.kind === "text").map((slot) => slot.markdown));
			const children = this.contentContainer.children;
			for (let i = 0; i < children.length; i++) {
				const child = children[i] as Markdown;
				if (!texts.has(child)) continue;
				const view = current(child, this.isStreaming, this.outputPad, this.markdownTheme);
				if (view) children[i] = view;
			}
		} catch (error) {
			debugLog(`reply view failed: ${error instanceof Error ? error.stack : error}`);
		}
	};
}

function tmux(args: string[]): string {
	try {
		return execFileSync("tmux", args, { encoding: "utf8", timeout: 500, stdio: ["ignore", "pipe", "ignore"] }).trim();
	} catch {
		return "";
	}
}

/** Why tmux images cannot work, or undefined when they can. */
function tmuxImageBlocker(): string | undefined {
	const pane = process.env.TMUX_PANE ? ["-t", process.env.TMUX_PANE] : [];
	const client = tmux(["display-message", "-p", ...pane, "#{client_termtype} #{client_termname}"]);
	if (!isPlaceholderTerminal(client)) return `the tmux client is not kitty or Ghostty (${client || "unknown"})`;
	const passthrough = tmux(["show-options", "-Apqv", ...pane, "allow-passthrough"]);
	if (passthrough !== "on" && passthrough !== "all") return "tmux allow-passthrough is off";
	return undefined;
}

function enableTmuxImages(): void {
	const stdout = process.stdout as NodeJS.WriteStream & { [PATCHED]?: true };
	if (stdout[PATCHED]) return;
	stdout[PATCHED] = true;

	const rawWrite = stdout.write.bind(stdout) as (chunk: string) => boolean;
	stdout.write = function (chunk: unknown, ...rest: unknown[]) {
		const text = typeof chunk === "string" && chunk.includes("\x1b_G") ? stripKittyApc(chunk) : chunk;
		return (rawWrite as (...args: unknown[]) => boolean)(text, ...rest);
	} as typeof stdout.write;

	const images = new TmuxImages(rawWrite);
	hookSlot[TMUX_IMAGES] = images;
	const proto = Image.prototype as unknown as { render(width: number): readonly string[] };
	const originalRender = proto.render;
	proto.render = function (this: object, width: number) {
		return images.render(this, originalRender.call(this, width), width);
	};

	// A focus-in sends again what tmux dropped while the session was hidden.
	// pi turns focus reports on itself only in fullscreen mode.
	rawWrite(FOCUS_REPORTS_ON);
	process.once("exit", () => rawWrite(FOCUS_REPORTS_OFF));

	// pi read the capabilities before extensions loaded; read them again with kitty.
	process.env.PI_IMAGE_PROTOCOL ??= "kitty";
	resetCapabilitiesCache();
}

/** pi pastes clipboard images and files with insertTextAtCursor; let the current hook rewrite the text. */
function hookEditorPaste(hook: PasteHook): void {
	hookSlot[PASTE_HOOK] = hook;
	const proto = Editor.prototype as unknown as {
		insertTextAtCursor(text: string): void;
		[PASTE_PATCHED]?: true;
	};
	if (proto[PASTE_PATCHED]) return;
	proto[PASTE_PATCHED] = true;
	const original = proto.insertTextAtCursor;
	proto.insertTextAtCursor = function (this: Editor, text: string) {
		const current = hookSlot[PASTE_HOOK];
		original.call(this, current ? current(this, text) : text);
	};
}

function messageText(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.filter((block): block is { type: "text"; text: string } => block?.type === "text")
		.map((block) => block.text)
		.join("\n");
}

function isImageFile(path: string): boolean {
	try {
		const stat = statSync(path);
		return stat.isFile() && stat.size <= MAX_IMAGE_BYTES;
	} catch {
		return false;
	}
}

interface Attachment extends ImagePath {
	id: number;
	data: string;
	label: string;
	thumbnail?: Image;
}

/** Thumbnails with their `#N` labels, side by side. */
class AttachmentStrip implements Component {
	constructor(
		private readonly items: Attachment[],
		private readonly theme: Theme,
		private readonly showImages: () => boolean,
	) {}

	render(width: number): string[] {
		const drawImages = this.showImages() && Boolean(getCapabilities().images);
		const blocks = this.items.map((item) => {
			const label = this.theme.fg("accent", `#${item.id}`) + this.theme.fg("dim", item.label);
			if (!drawImages) return { lines: [label], width: visibleWidth(label) };
			item.thumbnail ??= new Image(
				item.data,
				item.mimeType,
				{ fallbackColor: (s: string) => this.theme.fg("muted", s) },
				{ maxWidthCells: THUMBNAIL_COLUMNS, maxHeightCells: THUMBNAIL_ROWS, filename: item.path },
			);
			// Image.render keeps two cells of margin from the width it gets.
			const lines = item.thumbnail.render(THUMBNAIL_COLUMNS + 2);
			// A native kitty row is an escape sequence of no width; its size is in the sequence.
			const imageWidth = parseKittyImage(lines[0])?.columns ?? Math.max(0, ...lines.map(visibleWidth));
			return { lines: [...lines, label], width: Math.max(imageWidth, visibleWidth(label)) };
		});
		return layoutBlocks(blocks, width, 2, visibleWidth).map((line) =>
			line.includes("\x1b_G") ? line : truncateToWidth(line, width),
		);
	}

	invalidate(): void {
		for (const item of this.items) item.thumbnail?.invalidate();
	}
}

export function graphicRenderModule(pi: ExtensionAPI) {
	const noImages = noImageTerminal(process.env);
	if (noImages) {
		// pi picked kitty from a leaked KITTY_WINDOW_ID: show the text label, not empty rows.
		process.env.PI_IMAGE_PROTOCOL ??= "none";
		resetCapabilitiesCache();
	}
	const tmuxBlocker = process.env.TMUX && !noImages ? tmuxImageBlocker() : undefined;
	if (process.env.TMUX && !noImages && !tmuxBlocker) enableTmuxImages();

	/** False after session_shutdown: pi's session objects then throw, and replies drawn earlier must not use them. */
	let alive = true;
	const showImages = () => alive && pi.getSettings().terminal?.showImages !== false;

	let cwd = process.cwd();
	let theme: Theme | undefined;
	let repaint = () => {};
	const loadFigure = async (embed: Embed): Promise<Picture> => {
		try {
			const { bytes } = await fetchSource(embed.src, cwd, AbortSignal.timeout(FIGURE_LOAD_MS));
			const mimeType = sniffImageMime(bytes);
			if (!mimeType) throw new Error("not a png, jpeg, gif or webp image");
			const data = Buffer.from(bytes).toString("base64");
			debugLog(`loaded ${JSON.stringify(embed)} ${mimeType} ${data.length}b64`);
			return { data, mimeType };
		} catch (error) {
			debugLog(`failed ${JSON.stringify(embed)} ${error instanceof Error ? error.message : error}`);
			throw error;
		}
	};
	const store = new FigureStore<Picture>(FIGURE_CACHE, () => {
		if (!alive) return;
		try {
			repaint();
		} catch (error) {
			debugLog(`repaint failed: ${error instanceof Error ? error.message : error}`);
		}
	});
	// One count for the session: the hook below builds a new host for each reply.
	const order = new FigureOrder(RECENT_FIGURES);
	const replyHook: ReplyHook = (markdown, streaming, pad, markdownTheme) =>
		replyView(markdown, streaming, pad, markdownTheme, {
			cwd: () => cwd,
			theme: () => theme,
			showImages,
			imageColumns: () => (alive ? pi.getSettings().terminal?.imageWidthCells : undefined) ?? 60,
			store,
			order,
			load: loadFigure,
		});
	hookReplies(replyHook);

	/** Pasted images by token id; cleared when a message uses them. */
	const attachments = new Map<number, Attachment>();
	let nextId = 1;
	/** Image data sent to the model → the file it came from, until the message ends. */
	const sentImages = new Map<string, ImagePath>();
	let ui: ExtensionUIContext | undefined;
	let shownIds = "";
	const watchedEditors = new WeakSet<Editor>();

	const attach = (image: ImagePath): number | undefined => {
		if (!isImageFile(image.path)) return undefined;
		let data: string;
		try {
			data = readFileSync(image.path).toString("base64");
		} catch {
			return undefined;
		}
		const size = getImageDimensions(data, image.mimeType);
		const id = nextId++;
		attachments.set(id, { ...image, id, data, label: size ? ` ${size.widthPx}×${size.heightPx}` : "" });
		return id;
	};

	const showAttachments = (text: string) => {
		const items = imageTokenIds(text).flatMap((id) => attachments.get(id) ?? []);
		const ids = items.map((item) => item.id).join(",");
		if (!ui || ids === shownIds) return;
		shownIds = ids;
		ui.setWidget(
			ATTACHMENTS_WIDGET,
			items.length > 0 ? (_tui, theme) => new AttachmentStrip(items, theme, showImages) : undefined,
		);
	};

	/** Follows the editor's text, so a deleted token or a submit removes its thumbnail. */
	const watchEditor = (editor: Editor) => {
		if (watchedEditors.has(editor)) return;
		watchedEditors.add(editor);
		let onChange = editor.onChange;
		const notify = (text: string) => {
			onChange?.(text);
			showAttachments(text);
		};
		Object.defineProperty(editor, "onChange", {
			configurable: true,
			get: () => notify,
			set: (handler: ((text: string) => void) | undefined) => {
				onChange = handler;
			},
		});
	};

	hookEditorPaste((editor, text) => {
		if (!ui || !isOnlyImagePaths(text)) return text;
		const replaced = replaceImagePaths(text, homedir(), attach);
		if (replaced !== text) watchEditor(editor);
		return replaced;
	});

	const modelImage = async (item: Attachment, autoResize: boolean): Promise<ImageContent | undefined> => {
		if (!autoResize) return { type: "image", data: item.data, mimeType: item.mimeType };
		try {
			const resized = await resizeImage(new Uint8Array(Buffer.from(item.data, "base64")), item.mimeType);
			return resized ? { type: "image", data: resized.data, mimeType: resized.mimeType } : undefined;
		} catch {
			return undefined;
		}
	};

	pi.on("session_start", async (_event, ctx) => {
		if (tmuxBlocker && ctx.hasUI) ctx.ui.notify(`graphic-render: no images in tmux: ${tmuxBlocker}`, "warning");
		cwd = ctx.cwd;
		if (ctx.mode !== "tui") return;
		ui = ctx.ui;
		shownIds = "";
		theme = ctx.ui.theme;
		// setStatus repaints; extensions have no other way to ask for a render.
		// Use the ui read now: ctx.ui throws once the session is replaced.
		const sessionUi = ctx.ui;
		repaint = () => sessionUi.setStatus("graphic-render", undefined);
		const images = hookSlot[TMUX_IMAGES];
		if (images) {
			images.repaint = () => repaint();
			listenForFocus();
		}
	});

	pi.on("session_shutdown", async () => {
		alive = false;
		repaint = () => {};
		hookSlot[TMUX_IMAGES]?.shutdown();
		// /reload can install the new instance's hook first; clear only our own.
		if (hookSlot[REPLY_HOOK] === replyHook) hookSlot[REPLY_HOOK] = undefined;
	});

	pi.on("input", async (event) => {
		const used = imageTokenIds(event.text).flatMap((id) => attachments.get(id) ?? []);
		if (used.length === 0) return { action: "continue" };
		attachments.clear();
		nextId = 1;

		const settings = pi.getSettings().images;
		const pathOf = new Map(used.map((item) => [item.id, item.path]));
		if (settings?.blockImages) {
			return { action: "transform", text: replaceImageTokens(event.text, (id) => pathOf.get(id)), images: event.images };
		}
		const images = [...(event.images ?? [])];
		const failed = new Set<number>();
		for (const item of used) {
			const image = await modelImage(item, settings?.autoResize !== false);
			if (!image) {
				failed.add(item.id);
				continue;
			}
			images.push(image);
			sentImages.set(image.data, { path: item.path, mimeType: item.mimeType });
		}
		const text = replaceImageTokens(event.text, (id) => (failed.has(id) ? pathOf.get(id) : undefined));
		return { action: "transform", text, images };
	});

	pi.registerEntryRenderer<{ images: ImagePath[] }>(PREVIEW_ENTRY, (entry, _options, theme) => {
		if (!showImages()) return undefined;
		const container = new Container();
		for (const { path, mimeType } of entry.data?.images ?? []) {
			let data: string;
			try {
				data = readFileSync(path).toString("base64");
			} catch {
				container.addChild(new Text(theme.fg("muted", `[Image: ${path} (file is gone)]`), 0, 0));
				continue;
			}
			container.addChild(
				new Image(data, mimeType, { fallbackColor: (s: string) => theme.fg("muted", s) }, {
					maxWidthCells: pi.getSettings().terminal?.imageWidthCells ?? 60,
					filename: path,
				}),
			);
		}
		return container;
	});

	pi.on("message_end", async (event, ctx) => {
		if (event.message.role !== "user") return;
		const { content } = event.message;
		const images: ImagePath[] = [];
		if (Array.isArray(content)) {
			for (const block of content) {
				const sent = block.type === "image" ? sentImages.get(block.data) : undefined;
				if (!sent) continue;
				sentImages.delete(block.data);
				images.push(sent);
			}
		}
		const named = findImagePaths(messageText(content), homedir()).filter(({ path }) => isImageFile(path));
		images.push(...named.filter((image) => !images.some(({ path }) => path === image.path)));
		if (!ctx.hasUI || images.length === 0) return;
		// pi saves the user message only after message_end handlers return.
		// Append later, so that a resumed session shows the preview below it too.
		setTimeout(() => pi.appendEntry(PREVIEW_ENTRY, { images }), 0);
	});
}
