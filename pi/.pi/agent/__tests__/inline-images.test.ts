/**
 * kitty images through tmux: pi's raw kitty line must become passthrough
 * commands plus placeholder text that kitty maps back to the same image id,
 * row and column. Raw APC must not reach tmux (tmux makes it the pane title).
 */
import { describe, expect, it } from "vitest";
import {
	findImagePaths,
	isPlaceholderTerminal,
	MAX_PLACEHOLDER_CELLS,
	parseKittyImage,
	placeholderLines,
	resizeCommands,
	stripKittyApc,
	transmitCommands,
	wrapTmux,
} from "../extensions/inline-images/kitty-tmux.ts";

const ESC = "\x1b";
/** Same output as pi-tui encodeKitty(data, { columns, rows, imageId, moveCursor: false }). */
function piKittyLine(data: string, columns: number, rows: number, imageId: number): string {
	const params = ["a=T", "f=100", "q=2", "C=1", `c=${columns}`, `r=${rows}`, `i=${imageId}`];
	if (data.length <= 4096) return `${ESC}_G${params.join(",")};${data}${ESC}\\`;
	const chunks: string[] = [];
	for (let offset = 0; offset < data.length; offset += 4096) {
		const chunk = data.slice(offset, offset + 4096);
		const last = offset + 4096 >= data.length;
		chunks.push(
			offset === 0 ? `${ESC}_G${params.join(",")},m=1;${chunk}${ESC}\\` : `${ESC}_Gm=${last ? 0 : 1};${chunk}${ESC}\\`,
		);
	}
	return chunks.join("");
}

/** Decodes placeholder cells back to [row, column, idHighByte] per kitty's table order. */
function decodeCells(line: string): number[][] {
	const table = placeholderLines(1, MAX_PLACEHOLDER_CELLS, 1)[0];
	const marks = [...table.matchAll(/\u{10EEEE}(.)(.)/gu)].map((m) => m[2]);
	return [...line.matchAll(/\u{10EEEE}([^\u{10EEEE}\x1b]*)/gu)].map((m) => [...m[1]].map((d) => marks.indexOf(d)));
}

describe("parseKittyImage", () => {
	it("reads size, id and the joined data of a chunked line", () => {
		const data = "A".repeat(10_000);
		expect(parseKittyImage(piKittyLine(data, 40, 12, 7))).toEqual({ imageId: 7, columns: 40, rows: 12, data });
	});

	it("ignores lines that are not kitty images", () => {
		expect(parseKittyImage("")).toBeUndefined();
		expect(parseKittyImage("[Image: [image/png] 10x10]")).toBeUndefined();
		expect(parseKittyImage(`${ESC}_Ga=T,f=100;AAAA${ESC}\\`)).toBeUndefined();
	});
});

describe("transmitCommands", () => {
	it("sends every byte once, in passthrough chunks, with one virtual placement", () => {
		const data = "B".repeat(9000);
		const out = transmitCommands({ imageId: 9, columns: 4, rows: 2, data });
		const commands = [...out.matchAll(/\x1bPtmux;\x1b\x1b_G([^;]*);([^\x1b]*)\x1b\x1b\\\x1b\\/g)];
		expect(commands.map((c) => c[0]).join("")).toBe(out);
		expect(commands.map((c) => c[1])).toEqual(["a=T,U=1,f=100,q=2,i=9,c=4,r=2,m=1", "q=2,m=1", "q=2,m=0"]);
		expect(commands.map((c) => c[2]).join("")).toBe(data);
	});

	it("moves a resized image to a new virtual placement", () => {
		expect(resizeCommands({ imageId: 9, columns: 5, rows: 3, data: "" })).toBe(
			wrapTmux(`${ESC}_Ga=d,d=i,i=9,q=2${ESC}\\`) + wrapTmux(`${ESC}_Ga=p,U=1,i=9,c=5,r=3,q=2${ESC}\\`),
		);
	});
});

describe("placeholderLines", () => {
	it("gives each cell its row and column, colored with the low 24 id bits", () => {
		const lines = placeholderLines(0x00_12_34_56, 3, 2);
		expect(lines).toHaveLength(2);
		expect(lines[1].startsWith(`${ESC}[38;2;18;52;86m`)).toBe(true);
		expect(lines[1].endsWith(`${ESC}[39m`)).toBe(true);
		expect(decodeCells(lines[1])).toEqual([[1, 0], [1, 1], [1, 2]]);
	});

	it("puts the high id byte in a third diacritic", () => {
		const lines = placeholderLines((2 << 24) + 42, 2, 1);
		expect(lines[0].startsWith(`${ESC}[38;2;0;0;42m`)).toBe(true);
		expect(decodeCells(lines[0])).toEqual([[0, 0, 2], [0, 1, 2]]);
	});

	it("handles the largest pi image id", () => {
		expect(decodeCells(placeholderLines(2147483647, 1, 1)[0])).toEqual([[0, 0, 127]]);
	});
});

describe("stripKittyApc", () => {
	it("removes raw kitty commands and keeps passthrough-wrapped ones", () => {
		const wrapped = wrapTmux(`${ESC}_Ga=d,d=a,q=2${ESC}\\`);
		expect(stripKittyApc(`x${ESC}_Ga=d,d=a,q=2${ESC}\\y${wrapped}z`)).toBe(`xy${wrapped}z`);
	});
});

describe("isPlaceholderTerminal", () => {
	it("accepts kitty and Ghostty clients only", () => {
		expect(isPlaceholderTerminal("kitty(0.42.1) xterm-kitty")).toBe(true);
		expect(isPlaceholderTerminal(" xterm-ghostty")).toBe(true);
		expect(isPlaceholderTerminal("WezTerm xterm-256color")).toBe(false);
	});
});

describe("findImagePaths", () => {
	it("finds pasted and ~ paths and skips the rest", () => {
		const text = `look at /tmp/pi-clipboard-1.png, and "~/shots/a b.JPG" then ~/x.webp\nnot.png rel/c.gif /tmp/pi-clipboard-1.png`;
		expect(findImagePaths(text, "/home/u")).toEqual([
			{ path: "/tmp/pi-clipboard-1.png", mimeType: "image/png" },
			{ path: "/home/u/x.webp", mimeType: "image/webp" },
		]);
	});
});
