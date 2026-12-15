/**
 * `<img>` / `<iframe>` embeds in replies: parse the tag, find what `src`
 * points to, load its bytes.
 *
 * Ported from oh-my-pi packages/coding-agent/src/ui/transcript/figures/embed.tsx
 * (MIT, Copyright (c) 2025-2026 Can Bölük, (c) 2026 Stencil Labs, Inc.).
 */
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export interface Embed {
	readonly kind: "img" | "iframe";
	readonly src: string;
	/** `alt` of an image, `title` of a frame; may be empty. */
	readonly label: string;
	/** Stated size in CSS px. */
	readonly size?: { readonly w?: number; readonly h?: number };
}

/** An embed's target: a web address, or a local file and its file: URL. */
export type EmbedLink = { readonly url: string } | { readonly file: string; readonly url: string };

const ENTITIES: Readonly<Record<string, string>> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", "#39": "'" };

function decodeEntities(text: string): string {
	return text.replace(/&(amp|lt|gt|quot|apos|#39);/g, (match, name: string) => ENTITIES[name] ?? match);
}

function attribute(tag: string, name: string): string | undefined {
	const match = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag);
	return match ? decodeEntities(match[1] ?? match[2] ?? match[3] ?? "") : undefined;
}

function pixels(value: string | undefined): number | undefined {
	const match = value === undefined ? null : /^\s*(\d+(?:\.\d+)?)\s*(?:px)?\s*$/.exec(value);
	return match ? Number(match[1]) : undefined;
}

/** The embed an HTML line is (one `<img>` or `<iframe>` with a `src`), else undefined. */
export function parseEmbed(html: string): Embed | undefined {
	const source = html.trim();
	const img = /^<img\b[^>]*\/?>$/i.exec(source);
	const frame = /^<iframe\b[^>]*>\s*(?:<\/iframe>)?$/i.exec(source);
	const tag = img?.[0] ?? (frame ? source.slice(0, source.indexOf(">") + 1) : undefined);
	if (!tag) return undefined;
	const src = attribute(tag, "src");
	if (!src) return undefined;
	const w = pixels(attribute(tag, "width"));
	const h = pixels(attribute(tag, "height"));
	return {
		kind: img ? "img" : "iframe",
		src,
		label: attribute(tag, img ? "alt" : "title") ?? "",
		...(w !== undefined || h !== undefined ? { size: { ...(w ? { w } : {}), ...(h ? { h } : {}) } } : {}),
	};
}

/**
 * Where `src` points: a web URL, a `file:` URL, else a path under `cwd`.
 * As in HTML, a `?query` or `#fragment` after a path stays on the URL, not in the file name.
 */
export function embedLink(src: string, cwd: string): EmbedLink | undefined {
	if (/^data:/i.test(src)) return undefined;
	try {
		if (/^https?:\/\//i.test(src)) return { url: new URL(src).href };
		if (/^file:\/\//i.test(src)) return { file: fileURLToPath(src), url: new URL(src).href };
		if (/^[a-z][\w+.-]*:/i.test(src)) return undefined;
		const at = src.search(/[?#]/);
		const file = resolve(cwd, at < 0 ? src : src.slice(0, at));
		return { file, url: new URL(at < 0 ? "" : src.slice(at), pathToFileURL(file)).href };
	} catch {
		return undefined;
	}
}

/** The image type of `bytes`, from magic bytes (svg from its text); undefined for anything else. */
export function sniffImageMime(bytes: Uint8Array): string | undefined {
	const starts = (...values: number[]) => values.every((value, i) => bytes[i] === value);
	const ascii = (from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to));
	if (starts(0x89, 0x50, 0x4e, 0x47)) return "image/png";
	if (starts(0xff, 0xd8, 0xff)) return "image/jpeg";
	if (ascii(0, 4) === "GIF8") return "image/gif";
	if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp";
	const head = Buffer.from(bytes.subarray(0, 1024)).toString("utf8").replace(/^\uFEFF/, "");
	const rest = head.replace(/^\s*(?:<\?xml[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*|<!DOCTYPE[^>]*>\s*)*/i, "");
	return /^<svg\b/i.test(rest) ? "image/svg+xml" : undefined;
}

/** Most rows a stated height can take (R10: h=100000 gave 6250 rows). */
export const MAX_FIGURE_ROWS = 40;

interface PxSize {
	widthPx: number;
	heightPx: number;
}

/**
 * pi-tui Image limits. A stated size is CSS px (a cell is about 8 x 16 px).
 * Without a stated width, a picture does not grow past its natural width,
 * which is device px, so it divides by the real cell width.
 */
export function figureCells(
	size: Embed["size"],
	defaultColumns: number,
	natural?: PxSize,
	cell?: PxSize,
): { maxWidthCells: number; maxHeightCells?: number } {
	let maxWidthCells = defaultColumns;
	if (size?.w) maxWidthCells = Math.ceil(size.w / 8);
	else if (natural && cell) maxWidthCells = Math.min(defaultColumns, Math.max(1, Math.ceil(natural.widthPx / cell.widthPx)));
	return {
		maxWidthCells,
		...(size?.h ? { maxHeightCells: Math.min(MAX_FIGURE_ROWS, Math.ceil(size.h / 16)) } : {}),
	};
}

/** Largest source that loads (the same limit as pasted images). */
export const MAX_SOURCE_BYTES = 20 * 1024 * 1024;

const tooLarge = (max: number) => new Error(`larger than ${max} bytes`);

/** At most `max` bytes of a regular file; refuses devices, folders and larger files (GR3). */
async function readSmallFile(file: string, max: number, signal: AbortSignal): Promise<Uint8Array> {
	signal.throwIfAborted();
	// O_NONBLOCK: a FIFO opens at once (then fails the isFile check) instead of a wait for a writer.
	const handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK);
	try {
		const stat = await handle.stat();
		if (!stat.isFile()) throw new Error("not a regular file");
		if (stat.size > max) throw tooLarge(max);
		// One byte more than expected shows a file that grew after stat.
		const buffer = Buffer.alloc(stat.size + 1);
		let length = 0;
		while (length < buffer.length) {
			signal.throwIfAborted();
			const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
			if (bytesRead === 0) break;
			length += bytesRead;
		}
		if (length > stat.size) throw tooLarge(max);
		return new Uint8Array(buffer.subarray(0, length));
	} finally {
		await handle.close();
	}
}

/**
 * The bytes and type that `src` names: a data: URI or a local file.
 * Web addresses never load (GR1: a reply could leak data in an image URL).
 */
export async function fetchSource(
	src: string,
	cwd: string,
	signal: AbortSignal,
	maxBytes = MAX_SOURCE_BYTES,
): Promise<{ bytes: Uint8Array; mime?: string }> {
	const data = /^data:([^;,]*)(;base64)?,(.*)$/s.exec(src);
	if (data) {
		if (data[2] && Math.floor((data[3]!.length * 3) / 4) > maxBytes + 2) throw tooLarge(maxBytes);
		const body = data[2] ? Buffer.from(data[3]!, "base64") : Buffer.from(decodeURIComponent(data[3]!));
		if (body.length > maxBytes) throw tooLarge(maxBytes);
		return { bytes: new Uint8Array(body), mime: data[1] || undefined };
	}
	const link = embedLink(src, cwd);
	if (!link) throw new Error("not a web address or file");
	if (!("file" in link)) throw new Error("remote images are off");
	return { bytes: await readSmallFile(link.file, maxBytes, signal) };
}
