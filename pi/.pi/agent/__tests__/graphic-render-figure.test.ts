/**
 * Figures load once per source, report changes so the TUI can repaint, and
 * stay bounded in memory. Image type comes from the bytes, not the header.
 */
import { describe, expect, it } from "vitest";
import { figureCells, sniffImageMime } from "../extensions/graphic-render/embed.ts";
import { FigureStore } from "../extensions/graphic-render/store.ts";

const bytes = (...values: number[]) => new Uint8Array(values);
const text = (s: string) => new Uint8Array(Buffer.from(s));

describe("sniffImageMime", () => {
	it("finds png, jpeg, gif and webp from magic bytes", () => {
		expect(sniffImageMime(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a))).toBe("image/png");
		expect(sniffImageMime(bytes(0xff, 0xd8, 0xff, 0xe0))).toBe("image/jpeg");
		expect(sniffImageMime(text("GIF89a...."))).toBe("image/gif");
		expect(sniffImageMime(text("RIFF\0\0\0\0WEBPVP8 "))).toBe("image/webp");
	});

	it("finds svg text, with or without an xml prolog", () => {
		expect(sniffImageMime(text('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBe("image/svg+xml");
		expect(sniffImageMime(text('\uFEFF <?xml version="1.0"?>\n<!-- c -->\n<svg/>'))).toBe("image/svg+xml");
	});

	it("returns undefined for other data", () => {
		expect(sniffImageMime(text("<html><body>hi</body></html>"))).toBeUndefined();
		expect(sniffImageMime(bytes())).toBeUndefined();
	});
});

describe("figureCells", () => {
	it("uses the default width without a stated size", () => {
		expect(figureCells(undefined, 60)).toEqual({ maxWidthCells: 60 });
	});

	it("turns px into cells (8 px wide, 16 px high)", () => {
		expect(figureCells({ w: 400, h: 200 }, 60)).toEqual({ maxWidthCells: 50, maxHeightCells: 13 });
	});

	// The natural size is in device px: divide by the real cell size, not 8 (fable: HiDPI).
	it("does not scale a small picture up past its natural width", () => {
		const cell = { widthPx: 8, heightPx: 16 };
		expect(figureCells(undefined, 60, { widthPx: 160, heightPx: 80 }, cell)).toEqual({ maxWidthCells: 20 });
		expect(figureCells(undefined, 60, { widthPx: 4000, heightPx: 80 }, cell)).toEqual({ maxWidthCells: 60 });
	});

	it("uses the real cell width for the natural size (HiDPI)", () => {
		expect(figureCells(undefined, 60, { widthPx: 160, heightPx: 80 }, { widthPx: 20, heightPx: 40 })).toEqual({ maxWidthCells: 8 });
	});

	it("a stated width wins over the natural width", () => {
		expect(figureCells({ w: 400 }, 60, { widthPx: 160, heightPx: 80 }, { widthPx: 20, heightPx: 40 })).toEqual({ maxWidthCells: 50 });
	});

	it("gives at least 1 cell for a tiny picture", () => {
		expect(figureCells(undefined, 60, { widthPx: 1, heightPx: 1 }, { widthPx: 8, heightPx: 16 })).toEqual({ maxWidthCells: 1 });
	});

	// R10: h=100000 gave 6250 rows.
	it("limits a stated height to 40 rows", () => {
		expect(figureCells({ h: 100_000 }, 60)).toEqual({ maxWidthCells: 60, maxHeightCells: 40 });
		expect(figureCells({ h: 640 }, 60)).toEqual({ maxWidthCells: 60, maxHeightCells: 40 });
		expect(figureCells({ h: 624 }, 60)).toEqual({ maxWidthCells: 60, maxHeightCells: 39 });
	});

	it("keeps the default width when only the height is stated", () => {
		expect(figureCells({ h: 160 }, 60)).toEqual({ maxWidthCells: 60, maxHeightCells: 10 });
	});
});

describe("FigureStore", () => {
	const later = () => new Promise((r) => setTimeout(r, 0));

	it("starts pending, loads once, then holds the value and reports the change", async () => {
		let calls = 0;
		let changes = 0;
		const store = new FigureStore<string>(10, () => changes++);
		const load = async () => {
			calls++;
			return "png";
		};
		expect(store.get("a", load)).toEqual({ status: "pending" });
		expect(store.get("a", load)).toEqual({ status: "pending" });
		await later();
		expect(store.get("a", load)).toEqual({ status: "ready", value: "png" });
		expect(calls).toBe(1);
		expect(changes).toBe(1);
	});

	it("holds the error message of a failed load", async () => {
		const store = new FigureStore<string>(10, () => {});
		store.get("a", async () => {
			throw new Error("HTTP 404");
		});
		await later();
		expect(store.get("a", async () => "x")).toEqual({ status: "failed", error: "HTTP 404" });
	});

	it("drops the oldest entry past its limit", async () => {
		let calls = 0;
		const store = new FigureStore<number>(2, () => {});
		const load = async () => ++calls;
		store.get("a", load);
		store.get("b", load);
		store.get("c", load);
		await later();
		expect(store.get("b", load).status).toBe("ready");
		store.get("a", load); // was dropped: loads again
		expect(calls).toBe(4);
	});

	it("does not keep loading an entry that was dropped before it finished", async () => {
		const changes: string[] = [];
		const store = new FigureStore<string>(1, () => changes.push("x"));
		store.get("a", async () => "a");
		store.get("b", async () => "b");
		await later();
		expect(changes.length).toBe(1);
	});
});
