/**
 * Reply figures (figure.ts): an `<img>` line in a reply becomes a row with its
 * picture and a caption. Rows keep their picture, so a full cache cannot make
 * them load again, and each row owns its own kitty image.
 */
import { getCapabilities, getCellDimensions, Markdown, type MarkdownTheme, setCapabilities, setCellDimensions } from "@earendil-works/pi-tui";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Embed } from "../omp-lib/graphic-render/embed.ts";
import { FigureOrder, type FigureHost, type Picture, pictureCells, replyView } from "../omp-lib/graphic-render/figure.ts";
import { FigureStore } from "../omp-lib/graphic-render/store.ts";

// The real installed pi-tui under its package name, for this test and figure.ts (one instance).
vi.mock("@earendil-works/pi-tui", async () => {
	const { readdirSync } = await import("node:fs");
	const { homedir } = await import("node:os");
	const { join } = await import("node:path");
	const mise = join(homedir(), ".local/share/mise/installs/npm-earendil-works-pi-coding-agent/latest/node_modules/.mise");
	const dir = readdirSync(mise).find((n) => n.startsWith("@earendil-works+pi-tui@"))!;
	return import(join(mise, dir, "node_modules/@earendil-works/pi-tui/dist/index.js"));
});

const id = (s: string) => s;
const theme: MarkdownTheme = {
	heading: id, link: id, linkUrl: id, code: id, codeBlock: id, codeBlockBorder: id, quote: id, quoteBorder: id,
	hr: id, listBullet: id, bold: id, italic: id, strikethrough: id, underline: id,
};

/** A png header that says `w` x `h` px (pi-tui reads only the IHDR size). */
function png(w: number, h: number): Picture {
	const bytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
	bytes.writeUInt32BE(w, 16);
	bytes.writeUInt32BE(h, 20);
	return { data: bytes.toString("base64"), mimeType: "image/png" };
}

const later = () => new Promise((r) => setTimeout(r, 0));
const plain = (lines: readonly string[]) => lines.join("\n").replace(/\x1b\][^\x07]*\x07|\x1b\[[0-9;]*m|\x1b_G[^\x1b]*\x1b\\/g, "");
const imageIds = (lines: readonly string[]) => [...lines.join("\n").matchAll(/\x1b_G[^;]*\bi=(\d+)/g)].map((m) => Number(m[1]));

function host(over: Partial<FigureHost> & { loads?: Embed[] } = {}) {
	const loads: Embed[] = over.loads ?? [];
	let changes = 0;
	const h: FigureHost = {
		cwd: () => "/w",
		theme: () => undefined,
		showImages: () => true,
		imageColumns: () => 60,
		store: new FigureStore<Picture>(64, () => changes++),
		order: new FigureOrder(64),
		load: async (embed) => {
			loads.push(embed);
			return png(160, 80);
		},
		...over,
	};
	return { h, loads, changes: () => changes };
}

const view = (text: string, h: FigureHost, streaming = false) => replyView(new Markdown(text, 1, 0, theme), streaming, 1, theme, h);

let caps: ReturnType<typeof getCapabilities>;
let cell: ReturnType<typeof getCellDimensions>;
beforeEach(() => {
	caps = getCapabilities();
	cell = getCellDimensions();
	setCapabilities({ images: "kitty", trueColor: true, hyperlinks: true });
	setCellDimensions({ widthPx: 8, heightPx: 16 });
});
afterEach(() => {
	setCapabilities(caps);
	setCellDimensions(cell);
});

// O34: a resumed session with many images reads and keeps only the newest few.
describe("newest figures only", () => {
	const imgs = (...names: string[]) => names.map((n) => `<img src="${n}.png" alt="${n}">`).join("\n\n");

	it("loads only the newest N figures of one reply; older ones show a caption", async () => {
		const { h, loads } = host({ order: new FigureOrder(2) });
		const out = view(imgs("A", "B", "C"), h)!;
		out.render(80);
		await later();
		const text = plain(out.render(80));
		expect(loads.map((e) => e.src)).toEqual(["B.png", "C.png"]);
		expect(text).toContain("▣ A (not loaded: older)");
		expect(text).not.toContain("▣ B (");
		expect(imageIds(out.render(80)).length).toBe(2);
	});

	it("counts across replies in the order pi builds them (resume)", async () => {
		const { h, loads } = host({ order: new FigureOrder(2) });
		const replies = [view(imgs("A"), h)!, view(imgs("B"), h)!, view(imgs("C"), h)!];
		for (const r of replies) r.render(80);
		await later();
		expect(loads.map((e) => e.src)).toEqual(["B.png", "C.png"]);
		expect(plain(replies[0].render(80))).toContain("(not loaded: older)");
	});

	// O37: memory has a fixed limit, so a row that leaves the window drops its picture.
	it("drops a picture when its row leaves the newest N, and never loads it again", async () => {
		const { h, loads } = host({ order: new FigureOrder(1) });
		const first = view(imgs("A"), h)!;
		first.render(80);
		await later();
		expect(imageIds(first.render(80)).length).toBe(1);
		const second = view(imgs("B"), h)!;
		second.render(80);
		await later();
		for (let i = 0; i < 3; i++) first.render(80);
		await later();
		expect(imageIds(first.render(80))).toEqual([]);
		expect(plain(first.render(80))).toContain("▣ A (not loaded: older)");
		expect(loads.map((e) => e.src)).toEqual(["A.png", "B.png"]);
	});

	it("drops a picture that finishes after its row left the window", async () => {
		let release!: (p: Picture) => void;
		const { h } = host({ order: new FigureOrder(1), load: () => new Promise<Picture>((r) => (release = r)) });
		const first = view(imgs("A"), h)!;
		first.render(80);
		view(imgs("B"), h);
		release(png(160, 80));
		await later();
		expect(imageIds(first.render(80))).toEqual([]);
		expect(plain(first.render(80))).toContain("(not loaded: older)");
	});

	it("keeps a row's place while its reply streams", async () => {
		const { h, loads } = host({ order: new FigureOrder(1) });
		const md = new Markdown(imgs("A"), 1, 0, theme);
		replyView(md, true, 1, theme, h);
		md.setText(`${imgs("A")}\n\nmore text`);
		const out = replyView(md, true, 1, theme, h)!;
		out.render(80);
		await later();
		expect(loads.map((e) => e.src)).toEqual(["A.png"]);
	});
});

describe("replyView", () => {
	it("keeps pi's own Markdown for a reply without figures", () => {
		expect(view("Just text.", host().h)).toBeUndefined();
	});

	it("shows the text around a figure and a caption with its label", () => {
		const { h } = host({ showImages: () => false });
		const out = plain(view('Before.\n\n<img src="a.png" alt="Chart">\n\nAfter.', h)!.render(80));
		expect(out).toContain("Before.");
		expect(out).toContain("▣ Chart");
		expect(out).toContain("After.");
	});

	// S1: no svg figures; an iframe is a caption with a link.
	it("leaves a ```svg fence as markdown", () => {
		expect(view("```svg\n<svg/>\n```", host().h)).toBeUndefined();
	});

	it("shows an iframe as a caption only and never loads it", async () => {
		const { h, loads } = host();
		const out = view('<iframe src="a.html" title="Page"></iframe>', h)!;
		await later();
		expect(plain(out.render(80))).toContain("▣ Page");
		expect(plain(out.render(80))).not.toMatch(/loading|couldn't/);
		expect(loads).toEqual([]);
	});

	it("shows (loading), then the picture", async () => {
		const { h } = host();
		const out = view('<img src="a.png" alt="A">', h)!;
		expect(plain(out.render(80))).toContain("▣ A (loading)");
		await later();
		const lines = out.render(80);
		expect(imageIds(lines).length).toBe(1);
		expect(plain(lines)).not.toContain("(loading)");
	});

	it("shows why a load failed", async () => {
		const { h } = host({ load: async () => Promise.reject(new Error("remote images are off")) });
		const out = view('<img src="https://x/a.png" alt="A">', h)!;
		out.render(80);
		await later();
		expect(plain(out.render(80))).toContain("▣ A (couldn't load: remote images are off)");
	});

	it("does not load when images are off", async () => {
		const { h, loads } = host({ showImages: () => false });
		view('<img src="a.png" alt="A">', h)!.render(80);
		await later();
		expect(loads).toEqual([]);
	});

	// R4: with more figures than the cache holds, each frame evicted and reloaded (326 loads in 6 frames).
	it("loads each figure once, even when the cache is too small", async () => {
		const loads: Embed[] = [];
		let changes = 0;
		const { h } = host({ loads, store: new FigureStore<Picture>(1, () => changes++) });
		const out = view('<img src="a.png" alt="A">\n\n<img src="b.png" alt="B">\n\n<img src="c.png" alt="C">', h)!;
		for (let frame = 0; frame < 6; frame++) {
			out.render(80);
			await later();
		}
		expect(loads.map((e) => e.src)).toEqual(["a.png", "b.png", "c.png"]);
		expect(changes).toBeLessThanOrEqual(3);
	});

	// R7: a shared Image gave 2 rows the same kitty id, so one could replace the other.
	// F86: `a.png?0` … `a.png?39` each loaded the same 20 MB file again (1686 MB).
	it("loads one file one time, whatever its query, hash, path form or stated size", async () => {
		const { h, loads } = host();
		const text = ['<img src="a.png?0">', '<img src="a.png?1#x">', '<img src="./a.png">', '<img src="/w/a.png" width="80">', '<img src="file:///w/a.png">'].join("\n\n");
		const out = view(text, h)!;
		out.render(80);
		await later();
		out.render(80);
		expect(loads.length).toBe(1);
		expect(plain(out.render(80))).not.toContain("(loading)");
	});

	it("gives each row its own kitty image", async () => {
		const { h } = host();
		const first = view('<img src="a.png" alt="A">', h)!;
		const second = view('<img src="a.png" alt="A">', h)!;
		first.render(80);
		await later();
		const a = imageIds(first.render(80));
		const b = imageIds(second.render(80));
		expect(a.length).toBe(1);
		expect(b.length).toBe(1);
		expect(a[0]).not.toBe(b[0]);
	});

	// R6: invalidate was empty, so a cell-size change kept the old image rows.
	it("draws again after invalidate (cell size change) and keeps its kitty id", async () => {
		const { h } = host({ load: async () => png(800, 800) });
		const out = view('<img src="a.png" alt="A">', h)!;
		out.render(80);
		await later();
		const before = out.render(80);
		setCellDimensions({ widthPx: 8, heightPx: 32 });
		out.invalidate();
		const after = out.render(80);
		expect(after.length).toBeLessThan(before.length);
		expect(imageIds(after)).toEqual(imageIds(before));
	});
});

describe("pictureCells", () => {
	it("limits a picture to its natural width in real cells", () => {
		expect(pictureCells(png(160, 80), undefined, 60, { widthPx: 20, heightPx: 40 })).toEqual({ maxWidthCells: 8 });
	});

	it("uses the stated size when there is one", () => {
		expect(pictureCells(png(160, 80), { w: 400, h: 320 }, 60, { widthPx: 20, heightPx: 40 })).toEqual({ maxWidthCells: 50, maxHeightCells: 20 });
	});
});
