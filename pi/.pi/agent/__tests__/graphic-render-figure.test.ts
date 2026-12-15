/**
 * Figures load once per source, report changes so the TUI can repaint, and
 * stay bounded in memory. Image type comes from the bytes, not the header.
 */
import { describe, expect, it } from "vitest";
import { figureCells, sniffImageMime } from "../omp-lib/graphic-render/embed.ts";
import { FigureStore } from "../omp-lib/graphic-render/store.ts";

const bytes = (...values: number[]) => new Uint8Array(values);
const text = (s: string) => new Uint8Array(Buffer.from(s));

describe("sniffImageMime", () => {
	it("finds png, jpeg, gif and webp from magic bytes", () => {
		expect(sniffImageMime(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a))).toBe("image/png");
		expect(sniffImageMime(bytes(0xff, 0xd8, 0xff, 0xe0))).toBe("image/jpeg");
		expect(sniffImageMime(text("GIF89a...."))).toBe("image/gif");
		expect(sniffImageMime(text("RIFF\0\0\0\0WEBPVP8 "))).toBe("image/webp");
	});

	// pi cannot draw svg, so it is not an image here.
	it("does not take svg text for an image", () => {
		expect(sniffImageMime(text('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeUndefined();
		expect(sniffImageMime(text('\uFEFF <?xml version="1.0"?>\n<!-- c -->\n<svg/>'))).toBeUndefined();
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

	// R4: a dropped pending entry made each frame start the same slow load again.
	it("keeps a pending entry past its limit, so a slow load starts only once", async () => {
		let release!: (value: string) => void;
		let calls = 0;
		const slow = () => {
			calls++;
			return new Promise<string>((r) => (release = r));
		};
		const store = new FigureStore<string>(1, () => {});
		store.get("a", slow);
		store.get("b", async () => "b");
		store.get("a", slow);
		expect(calls).toBe(1);
		release("a");
		await later();
		expect(store.get("a", slow)).toEqual({ status: "ready", value: "a" });
		expect(calls).toBe(1);
	});

	// F86: 100 slow figures ran 100 loads at one time, each with its file in memory.
	it("runs at most maxParallel loads, and starts the next one when a load ends or fails", async () => {
		const started: string[] = [];
		const done = new Map<string, { ok: (v: string) => void; fail: (e: Error) => void }>();
		const load = (key: string) => () => {
			started.push(key);
			return new Promise<string>((ok, fail) => done.set(key, { ok, fail }));
		};
		const store = new FigureStore<string>(64, () => {}, 2);
		for (const key of ["a", "b", "c", "d"]) store.get(key, load(key));
		store.get("c", load("c")); // waiting: must not start twice
		expect(started).toEqual(["a", "b"]);
		expect(store.get("c", load("c"))).toEqual({ status: "pending" });
		done.get("a")!.ok("A");
		await later();
		expect(started).toEqual(["a", "b", "c"]);
		done.get("b")!.fail(new Error("bad"));
		await later();
		expect(started).toEqual(["a", "b", "c", "d"]);
		expect(store.get("b", load("b"))).toEqual({ status: "failed", error: "bad" });
	});

	it("runs 4 loads at one time by default", () => {
		let running = 0;
		const store = new FigureStore<string>(64, () => {});
		for (let i = 0; i < 10; i++)
			store.get(String(i), () => {
				running++;
				return new Promise<string>(() => {});
			});
		expect(running).toBe(4);
	});

	it("drops the oldest settled entry before any pending one", async () => {
		let calls = 0;
		const never = () => {
			calls++;
			return new Promise<string>(() => {});
		};
		const store = new FigureStore<string>(2, () => {});
		store.get("b", never); // oldest, still pending
		store.get("a", async () => "a");
		await later();
		store.get("c", never); // past the limit: a goes, b stays
		store.get("b", never);
		expect(calls).toBe(2);
		expect(store.get("a", async () => "again")).toEqual({ status: "pending" }); // a was dropped
	});
});
