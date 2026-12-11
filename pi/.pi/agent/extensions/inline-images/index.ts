/**
 * Inline Images Extension
 *
 * 1. Shows images inside tmux when the terminal outside tmux is kitty or
 *    Ghostty. pi turns images off whenever $TMUX is set. This extension turns
 *    them on and draws pi's kitty images as Unicode placeholders, with the image
 *    data sent through tmux passthrough (see kitty-tmux.ts).
 *    Needs `set -g allow-passthrough on` (or `all`) in tmux.
 * 2. Shows a preview of the images that a user message names by path, below
 *    that message. Ctrl+V pastes an image as a /tmp/pi-clipboard-*.png path,
 *    and pi shows only the path text.
 *
 * Display only: the message that goes to the model does not change.
 * `terminal.images` in settings or PI_IMAGE_PROTOCOL still win over step 1.
 */

import { execFileSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Container, Image, resetCapabilitiesCache, Text } from "@earendil-works/pi-tui";
import {
	findImagePaths,
	type ImagePath,
	isPlaceholderTerminal,
	type KittyImage,
	parseKittyImage,
	placeholderLines,
	resizeCommands,
	stripKittyApc,
	transmitCommands,
} from "./kitty-tmux.ts";

const PREVIEW_ENTRY = "inline-images-preview";
const MAX_PREVIEW_BYTES = 20 * 1024 * 1024;
/** pi re-imports extensions on /reload; patch pi's shared classes one time only. */
const PATCHED = Symbol.for("inline-images.tmux-patched");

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

	/** Image id → the "columns x rows" of its virtual placement in kitty. */
	const placed = new Map<number, string>();
	const place = (image: KittyImage) => {
		const size = `${image.columns}x${image.rows}`;
		const previous = placed.get(image.imageId);
		if (previous === size) return;
		rawWrite(previous === undefined ? transmitCommands(image) : resizeCommands(image));
		placed.set(image.imageId, size);
	};

	type Rendered = { source: string[]; lines: string[] };
	const cache = new WeakMap<object, Rendered>();
	const proto = Image.prototype as unknown as { render(width: number): string[] };
	const originalRender = proto.render;
	proto.render = function (this: object, width: number) {
		const lines = originalRender.call(this, width);
		const cached = cache.get(this);
		if (cached?.source === lines) return cached.lines;
		const image = parseKittyImage(lines[0]);
		if (!image) return lines;
		place(image);
		const out = placeholderLines(image.imageId, image.columns, image.rows);
		cache.set(this, { source: lines, lines: out });
		return out;
	};

	// pi read the capabilities before extensions loaded; read them again with kitty.
	process.env.PI_IMAGE_PROTOCOL ??= "kitty";
	resetCapabilitiesCache();
}

function messageText(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.filter((block): block is { type: "text"; text: string } => block?.type === "text")
		.map((block) => block.text)
		.join("\n");
}

function existingImages(text: string): ImagePath[] {
	return findImagePaths(text, homedir()).filter(({ path }) => {
		try {
			const stat = statSync(path);
			return stat.isFile() && stat.size <= MAX_PREVIEW_BYTES;
		} catch {
			return false;
		}
	});
}

export default function (pi: ExtensionAPI) {
	const tmuxBlocker = process.env.TMUX ? tmuxImageBlocker() : undefined;
	if (process.env.TMUX && !tmuxBlocker) enableTmuxImages();

	pi.on("session_start", async (_event, ctx) => {
		if (tmuxBlocker && ctx.hasUI) ctx.ui.notify(`inline-images: no images in tmux: ${tmuxBlocker}`, "warning");
	});

	pi.registerEntryRenderer<{ images: ImagePath[] }>(PREVIEW_ENTRY, (entry, _options, theme) => {
		const { terminal } = pi.getSettings();
		if (terminal?.showImages === false) return undefined;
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
					maxWidthCells: terminal?.imageWidthCells ?? 60,
					filename: path,
				}),
			);
		}
		return container;
	});

	pi.on("message_end", async (event, ctx) => {
		if (!ctx.hasUI || event.message.role !== "user") return;
		const images = existingImages(messageText(event.message.content));
		if (images.length === 0) return;
		// pi saves the user message only after message_end handlers return.
		// Append later, so that a resumed session shows the preview below it too.
		setTimeout(() => pi.appendEntry(PREVIEW_ENTRY, { images }), 0);
	});
}
