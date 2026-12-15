/**
 * Pure helpers for pasted images: find image paths in text, swap them for
 * `[image #N]` tokens, and lay out thumbnails side by side. No pi imports.
 */

const IMAGE_TYPES: Record<string, string> = {
	png: "image/png",
	jpg: "image/jpeg",
	jpeg: "image/jpeg",
	gif: "image/gif",
	webp: "image/webp",
};

/** An absolute or ~ path with an image extension, between spaces, quotes or brackets. */
const IMAGE_PATH = /(?<=^|[\s"'`(])([~/][^\s"'`()]*\.(png|jpe?g|gif|webp))(?=$|[\s"'`),.:;!?])/gi;
const IMAGE_TOKEN = /\[image #(\d+)\]/g;

export interface ImagePath {
	path: string;
	mimeType: string;
}

function resolvePath(raw: string, home: string): string | undefined {
	const path = raw.startsWith("~/") ? home + raw.slice(1) : raw;
	return path.startsWith("/") ? path : undefined;
}

/** Image paths in user text, as Ctrl+V pastes them; no duplicates. */
export function findImagePaths(text: string, home: string): ImagePath[] {
	const found = new Map<string, ImagePath>();
	for (const match of text.matchAll(IMAGE_PATH)) {
		const path = resolvePath(match[1], home);
		if (path) found.set(path, { path, mimeType: IMAGE_TYPES[match[2].toLowerCase()] });
	}
	return [...found.values()];
}

export function imageToken(id: number): string {
	return `[image #${id}]`;
}

/** True when pasted text is image paths only (pi pastes clipboard images and copied files so). */
export function isOnlyImagePaths(text: string): boolean {
	return text.trim() !== "" && text.replace(IMAGE_PATH, "").replace(/[\s"']/g, "") === "";
}

/**
 * Replaces each image path in pasted text with the token of the id that
 * `attach` gives it. A path that `attach` refuses (no file) stays as it is.
 */
export function replaceImagePaths(
	text: string,
	home: string,
	attach: (image: ImagePath) => number | undefined,
): string {
	return text.replace(IMAGE_PATH, (raw: string, _path: string, extension: string) => {
		const path = resolvePath(raw, home);
		if (!path) return raw;
		const id = attach({ path, mimeType: IMAGE_TYPES[extension.toLowerCase()] });
		return id === undefined ? raw : imageToken(id);
	});
}

/** Ids of the `[image #N]` tokens in text, in order, no duplicates. */
export function imageTokenIds(text: string): number[] {
	return [...new Set([...text.matchAll(IMAGE_TOKEN)].map((match) => Number(match[1])))];
}

/** Replaces each token with `replace(id)`; a token without a replacement stays. */
export function replaceImageTokens(text: string, replace: (id: number) => string | undefined): string {
	return text.replace(IMAGE_TOKEN, (token: string, id: string) => replace(Number(id)) ?? token);
}

export interface Block {
	lines: readonly string[];
	/** Cells the block takes; image rows can contain zero-width escape sequences only. */
	width: number;
}

/**
 * Puts blocks side by side, `gap` cells apart, and starts a new row of blocks
 * when the next one does not fit in `maxWidth`. Every block line is padded to
 * the block width, so the next block starts in the same column on each line.
 */
export function layoutBlocks(
	blocks: readonly Block[],
	maxWidth: number,
	gap: number,
	measure: (line: string) => number,
): string[] {
	const out: string[] = [];
	let row: Block[] = [];
	let rowWidth = 0;
	const flush = () => {
		const height = Math.max(...row.map((block) => block.lines.length));
		for (let index = 0; index < height; index++) {
			out.push(
				row
					.map((block, column) => {
						const line = block.lines[index] ?? "";
						const isLast = column === row.length - 1;
						return isLast ? line : line + " ".repeat(Math.max(0, block.width - measure(line)) + gap);
					})
					.join(""),
			);
		}
		row = [];
		rowWidth = 0;
	};
	for (const block of blocks) {
		const needed = row.length === 0 ? block.width : rowWidth + gap + block.width;
		if (row.length > 0 && needed > maxWidth) flush();
		rowWidth = row.length === 0 ? block.width : rowWidth + gap + block.width;
		row.push(block);
	}
	if (row.length > 0) flush();
	return out;
}
