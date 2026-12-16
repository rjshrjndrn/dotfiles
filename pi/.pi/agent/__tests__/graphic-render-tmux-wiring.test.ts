/**
 * graphic-render index.ts in tmux: pi's Image goes through TmuxImages, focus
 * reports come from a stdin "data" listener, and session_shutdown frees the
 * images. In fullscreen mode pi-tui consumes focus reports before any
 * onTerminalInput listener, so the listener reads stdin, which consumes nothing. /reload loads a new module instance; it
 * must reach the same TmuxImages, because the patches stay from the first one.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

async function installed(name: string, entry: string) {
	const { readdirSync } = await import("node:fs");
	const { homedir } = await import("node:os");
	const { join } = await import("node:path");
	const mise = join(homedir(), ".local/share/mise/installs/npm-earendil-works-pi-coding-agent/latest/node_modules/.mise");
	const dir = readdirSync(mise).find((n) => n.startsWith(`@earendil-works+${name}@`))!;
	return import(join(mise, dir, "node_modules/@earendil-works", name, entry));
}
vi.mock("@earendil-works/pi-tui", () => installed("pi-tui", "dist/index.js"));
vi.mock("@earendil-works/pi-coding-agent", () => installed("pi-coding-agent", "dist/index.js"));
// tmuxImageBlocker asks tmux for the client terminal and allow-passthrough.
vi.mock("node:child_process", async (importOriginal) => ({
	...(await importOriginal<typeof import("node:child_process")>()),
	execFileSync: (_cmd: string, args: string[]) => (args.includes("allow-passthrough") ? "all" : "xterm-kitty xterm-kitty"),
}));

const ESC = "\x1b";
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const PLACEHOLDER = "\u{10EEEE}";

const writes: string[] = [];
const realWrite = process.stdout.write;
const saved = { TMUX: process.env.TMUX, PROTOCOL: process.env.PI_IMAGE_PROTOCOL };
beforeAll(() => {
	process.env.TMUX = "/tmp/tmux-test,1,0";
	process.stdout.write = ((chunk: unknown) => (writes.push(String(chunk)), true)) as typeof process.stdout.write;
});
afterAll(() => {
	process.stdout.write = realWrite;
	for (const [key, value] of [["TMUX", saved.TMUX], ["PI_IMAGE_PROTOCOL", saved.PROTOCOL]] as const) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
});

function fakePi() {
	const handlers = new Map<string, ((e: any, ctx: any) => unknown)[]>();
	return {
		on: (event: string, fn: any) => handlers.set(event, [...(handlers.get(event) ?? []), fn]),
		registerEntryRenderer: () => {},
		appendEntry: () => {},
		getSettings: () => ({ terminal: {}, images: {} }),
		async emit(event: string, e: any, ctx: any) {
			for (const fn of handlers.get(event) ?? []) await fn(e, ctx);
		},
	};
}

/** Starts one module instance, like pi at startup or after /reload. */
async function start() {
	const { graphicRenderModule } = await import("../omp-lib/graphic-render/index.ts");
	const pi = fakePi();
	graphicRenderModule(pi as any);
	const ui = {
		setStatus: vi.fn(),
		notify: () => {},
		theme: { fg: (_c: string, s: string) => s },
		setWidget: () => {},
		getEditorComponent: () => undefined,
	};
	const ctx = { mode: "tui", hasUI: true, cwd: process.cwd(), ui };
	const listenersBefore = process.stdin.listenerCount("data");
	await pi.emit("session_start", { reason: "startup" }, ctx);
	return { pi, ctx, listenersBefore };
}

const typeIntoStdin = (data: string) => process.stdin.emit("data", Buffer.from(data));

async function newImage() {
	const { Image } = await import("@earendil-works/pi-tui");
	return new Image(PNG, "image/png", { fallbackColor: (s: string) => s }, {}, { widthPx: 1, heightPx: 1 });
}

describe("graphic-render wiring in tmux", () => {
	it("turns on focus reports and draws pi's Image as placeholder rows", async () => {
		const { pi, ctx } = await start();
		expect(writes.join("")).toContain(`${ESC}[?1004h`);
		const lines = (await newImage()).render(80);
		expect(lines[0]).toContain(PLACEHOLDER);
		await pi.emit("session_shutdown", { reason: "quit" }, ctx);
	});

	it("adds no stdin listener before session_start, and one after it", async () => {
		vi.resetModules();
		const before = process.stdin.listenerCount("data");
		const { graphicRenderModule } = await import("../omp-lib/graphic-render/index.ts");
		graphicRenderModule(fakePi() as any);
		expect(process.stdin.listenerCount("data")).toBe(before);
		const first = await start();
		const after = process.stdin.listenerCount("data");
		expect(after).toBeGreaterThanOrEqual(1);
		await first.pi.emit("session_shutdown", { reason: "quit" }, first.ctx);
		const second = await start();
		expect(process.stdin.listenerCount("data")).toBe(after);
		await second.pi.emit("session_shutdown", { reason: "quit" }, second.ctx);
	});

	it("sends again on focus-in read from stdin", async () => {
		const { pi, ctx } = await start();
		typeIntoStdin(`${ESC}[O`);
		(await newImage()).render(80);
		writes.length = 0;
		typeIntoStdin(`${ESC}[I`);
		expect(writes.join("")).toContain(`${ESC}Ptmux;${ESC}${ESC}_Ga=T,U=1`);
		await pi.emit("session_shutdown", { reason: "quit" }, ctx);
	});

	it("frees its images on session_shutdown", async () => {
		const { pi, ctx } = await start();
		(await newImage()).render(80);
		writes.length = 0;
		await pi.emit("session_shutdown", { reason: "quit" }, ctx);
		expect(writes.join("")).toContain("a=d,d=I,i=");
	});

	it("reaches the same images from a new instance after /reload", async () => {
		const first = await start();
		await first.pi.emit("session_shutdown", { reason: "reload" }, first.ctx);
		vi.resetModules();
		const second = await start();
		expect(process.stdin.listenerCount("data")).toBe(second.listenersBefore);
		// The patch and its TmuxImages outlive each test; earlier tests left the focus in.
		typeIntoStdin(`${ESC}[O`);
		(await newImage()).render(80);
		writes.length = 0;
		typeIntoStdin(`${ESC}[I`);
		expect(writes.join("")).toContain(`${ESC}_Ga=T,U=1`);
		await second.pi.emit("session_shutdown", { reason: "quit" }, second.ctx);
	});
});
