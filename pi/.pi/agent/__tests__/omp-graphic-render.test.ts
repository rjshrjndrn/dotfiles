/**
 * graphic-render is one OMP module: omp(pi) starts it, and pi does not also
 * load it as its own extension (R22: two instances would patch pi twice).
 */
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AssistantMessageComponent } from "@earendil-works/pi-coding-agent";
import { getCapabilities, type MarkdownTheme, setCapabilities } from "@earendil-works/pi-tui";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// The real installed pi packages under their names, shared by this test and the modules.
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
vi.mock("@earendil-works/pi-ai", () => ({ StringEnum: () => ({}) }));
vi.mock("typebox", () => ({ Type: new Proxy({}, { get: () => () => ({}) }) }));
// Not under test; its node_modules package imports pi outside these mocks.
vi.mock("../omp-lib/lsp-module.ts", () => ({ lspModule: () => {} }));

const id = (s: string) => s;
const mdTheme: MarkdownTheme = {
	heading: id, link: id, linkUrl: id, code: id, codeBlock: id, codeBlockBorder: id, quote: id, quoteBorder: id,
	hr: id, listBullet: id, bold: id, italic: id, strikethrough: id, underline: id,
};
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const plain = (lines: readonly string[]) => lines.join("\n").replace(/\x1b\][^\x07]*\x07|\x1b\[[0-9;]*m|\x1b_G[^\x1b]*\x1b\\/g, "");

/** Records handlers and entry renderers; every other pi call does nothing. */
function fakePi() {
	const handlers = new Map<string, ((e: any, ctx: any) => unknown)[]>();
	const entryRenderers: string[] = [];
	const known: Record<string, unknown> = {
		on: (event: string, fn: any) => handlers.set(event, [...(handlers.get(event) ?? []), fn]),
		registerEntryRenderer: (type: string) => entryRenderers.push(type),
		getAllTools: () => [],
		getSettings: () => ({ terminal: {}, images: {} }),
	};
	const pi = new Proxy(known, { get: (target, key: string) => target[key] ?? (() => undefined) });
	return {
		pi,
		entryRenderers,
		async emit(event: string, e: any, ctx: any) {
			for (const fn of handlers.get(event) ?? []) await fn(e, ctx);
		},
	};
}

let caps: ReturnType<typeof getCapabilities>;
let dir: string;
const savedTmux = process.env.TMUX;
beforeAll(() => {
	delete process.env.TMUX;
	caps = getCapabilities();
	setCapabilities({ images: "kitty", trueColor: true, hyperlinks: true });
	dir = mkdtempSync(join(tmpdir(), "omp-gr-"));
	writeFileSync(join(dir, "a.png"), Buffer.from(PNG, "base64"));
});
afterAll(() => {
	setCapabilities(caps);
	if (savedTmux !== undefined) process.env.TMUX = savedTmux;
});

describe("omp graphic-render module", () => {
	it("starts with omp(pi): image previews and figures in replies", async () => {
		const { default: omp } = await import("../extensions/omp.ts");
		const fake = fakePi();
		omp(fake.pi as any);
		expect(fake.entryRenderers).toContain("inline-images-preview");

		const ui = { setStatus: () => {}, notify: () => {}, theme: { fg: (_c: string, s: string) => s }, setWidget: () => {}, setWorkingMessage: () => {}, setHiddenThinkingLabel: () => {}, getEditorComponent: () => undefined, setEditorComponent: () => {} };
		const ctx = { mode: "tui", hasUI: true, cwd: dir, ui, sessionManager: { getEntries: () => [], getBranch: () => [] } };
		await fake.emit("session_start", { reason: "startup" }, ctx);
		const reply = new AssistantMessageComponent({ role: "assistant", content: [{ type: "text", text: '<img src="a.png" alt="Dot">' }], stopReason: "stop" } as any, false, mdTheme);
		expect(plain(reply.render(80))).toContain("▣ Dot");
		await fake.emit("session_shutdown", { reason: "quit" }, ctx);
	});

	it("is not also a separate extension that pi loads on its own", () => {
		expect(existsSync(join(__dirname, "../extensions/graphic-render"))).toBe(false);
	});
});
