/**
 * TmuxImages: the body of the Image.render patch in tmux. It must keep at most
 * 8 images in kitty, show a 1-row label for older ones, and send again on
 * focus-in what tmux dropped while the session was hidden.
 */
import { imageFallback, visibleWidth } from "@earendil-works/pi-tui";
import { describe, expect, it, vi } from "vitest";
import {
	deleteCommands,
	type KittyImage,
	oldImageLabel,
	placeholderLines,
	transmitCommands,
} from "../omp-lib/graphic-render/kitty-tmux.ts";
import { TmuxImages } from "../omp-lib/graphic-render/tmux-images.ts";

async function installed(name: string, entry: string) {
	const { readdirSync } = await import("node:fs");
	const { homedir } = await import("node:os");
	const { join } = await import("node:path");
	const mise = join(homedir(), ".local/share/mise/installs/npm-earendil-works-pi-coding-agent/latest/node_modules/.mise");
	const dir = readdirSync(mise).find((n) => n.startsWith(`@earendil-works+${name}@`))!;
	return import(join(mise, dir, "node_modules/@earendil-works", name, entry));
}
vi.mock("@earendil-works/pi-tui", () => installed("pi-tui", "dist/index.js"));

const ESC = "\x1b";
/** 1x1 PNG. */
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

/** The lines pi's Image.render gives for a kitty image: the kitty line, then empty rows. */
function piLines(imageId: number, columns = 10, rows = 3): string[] {
	const params = ["a=T", "f=100", "q=2", "C=1", `c=${columns}`, `r=${rows}`, `i=${imageId}`];
	return [`${ESC}_G${params.join(",")};${PNG}${ESC}\\`, ...Array(rows - 1).fill("")];
}
const image = (imageId: number, columns = 10, rows = 3): KittyImage => ({ imageId, columns, rows, data: PNG });
const LABEL = oldImageLabel(imageFallback("image/png", { widthPx: 1, heightPx: 1 }), 8);

function setup() {
	const writes: string[] = [];
	const images = new TmuxImages((s) => writes.push(s));
	images.repaint = vi.fn();
	const owners = Array.from({ length: 10 }, () => ({}));
	const lines = owners.map((_, i) => piLines(i + 1));
	const render = (i: number, width = 80) => images.render(owners[i], lines[i], width);
	return { writes, images, owners, lines, render };
}

describe("TmuxImages budget", () => {
	it("sends a live image one time and draws placeholder rows", () => {
		const { writes, render } = setup();
		const first = render(0);
		expect(first).toEqual(placeholderLines(1, 10, 3));
		expect(writes).toEqual([transmitCommands(image(1))]);
		expect(render(0)).toBe(first);
		expect(writes).toHaveLength(1);
	});

	it("frees the oldest image before it sends the 9th, and asks for a repaint", () => {
		const { writes, images, render } = setup();
		for (let i = 0; i < 8; i++) render(i);
		writes.length = 0;
		render(8);
		expect(writes).toEqual([deleteCommands(1), transmitCommands(image(9))]);
		expect(images.repaint).toHaveBeenCalledTimes(1);
	});

	it("draws a 1-row label for an old image, also when pi's lines are the same", () => {
		const { render } = setup();
		for (let i = 0; i < 9; i++) render(i);
		expect(render(0)).toEqual([LABEL]);
	});

	it("cuts the label to the width", () => {
		const { render } = setup();
		for (let i = 0; i < 9; i++) render(i);
		expect(visibleWidth(render(0, 20)[0])).toBeLessThanOrEqual(20);
		expect(render(0, 200)).toEqual([LABEL]);
	});

	it("sends nothing for an old image when its size changes", () => {
		const { writes, images, owners, render } = setup();
		for (let i = 0; i < 9; i++) render(i);
		writes.length = 0;
		images.render(owners[0], piLines(1, 5, 2), 40);
		expect(writes).toEqual([]);
	});

	it("passes through lines that are not a kitty image", () => {
		const { writes, images } = setup();
		const lines = ["[Image: image/png 1x1]"];
		expect(images.render({}, lines, 80)).toBe(lines);
		expect(writes).toEqual([]);
	});
});

describe("TmuxImages focus", () => {
	it("sends again on focus-in the images sent before it, one time", () => {
		const { writes, images, render } = setup();
		render(0);
		writes.length = 0;
		images.input(`${ESC}[I`);
		expect(writes).toEqual([transmitCommands(image(1))]);
		images.input(`${ESC}[I`);
		expect(writes).toHaveLength(1);
	});

	it("frees again on focus-in the images freed without focus", () => {
		const { writes, images, render } = setup();
		images.input(`${ESC}[O`);
		for (let i = 0; i < 9; i++) render(i);
		writes.length = 0;
		images.input(`${ESC}[I`);
		expect(writes).toContain(deleteCommands(1));
	});

	it("does nothing for input with no focus report", () => {
		const { writes, images, render } = setup();
		render(0);
		writes.length = 0;
		images.input("a");
		expect(writes).toEqual([]);
	});
});

describe("TmuxImages shutdown", () => {
	it("frees all images it sent, and the next render sends again", () => {
		const { writes, images, render } = setup();
		render(0);
		render(1);
		writes.length = 0;
		images.shutdown();
		expect(writes).toEqual([deleteCommands(1), deleteCommands(2)]);
		writes.length = 0;
		render(0);
		expect(writes).toEqual([transmitCommands(image(1))]);
	});
});
