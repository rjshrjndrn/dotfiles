/**
 * graphic-render wiring (index.ts) against the real pi 1.9.1 reply component.
 * A reply with an `<img>` line draws a figure row. A stale session after /new,
 * /resume or /reload must not crash pi (fable R2), and a pi update that changes
 * the private fields must not break replies (fable R5).
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AssistantMessageComponent } from "@earendil-works/pi-coding-agent";
import { getCapabilities, type MarkdownTheme, setCapabilities } from "@earendil-works/pi-tui";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

// The real installed pi packages under their names, shared by this test and index.ts.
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

const id = (s: string) => s;
const mdTheme: MarkdownTheme = {
	heading: id, link: id, linkUrl: id, code: id, codeBlock: id, codeBlockBorder: id, quote: id, quoteBorder: id,
	hr: id, listBullet: id, bold: id, italic: id, strikethrough: id, underline: id,
};
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const later = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const plain = (lines: readonly string[]) => lines.join("\n").replace(/\x1b\][^\x07]*\x07|\x1b\[[0-9;]*m|\x1b_G[^\x1b]*\x1b\\/g, "");

function fakePi() {
	const handlers = new Map<string, ((e: any, ctx: any) => unknown)[]>();
	let settingsThrow = false;
	return {
		handlers,
		breakSettings: () => (settingsThrow = true),
		on: (event: string, fn: any) => handlers.set(event, [...(handlers.get(event) ?? []), fn]),
		registerEntryRenderer: () => {},
		appendEntry: () => {},
		getSettings: () => {
			if (settingsThrow) throw new Error("stale session");
			return { terminal: {}, images: {} };
		},
		async emit(event: string, e: any, ctx: any) {
			for (const fn of handlers.get(event) ?? []) await fn(e, ctx);
		},
	};
}

/** A ctx whose `ui` getter throws once the session is stale, as pi's does. */
function fakeCtx(cwd: string) {
	let stale = false;
	const setStatus = vi.fn();
	const ui = { setStatus, notify: () => {}, theme: { fg: (_c: string, s: string) => s }, setWidget: () => {}, getEditorComponent: () => undefined };
	const ctx = {
		mode: "tui",
		hasUI: true,
		cwd,
		get ui() {
			if (stale) throw new Error("This extension ctx is stale after session replacement or reload.");
			return ui;
		},
	};
	return { ctx, setStatus, goStale: () => (stale = true) };
}

const reply = (text: string) =>
	new AssistantMessageComponent({ role: "assistant", content: [{ type: "text", text }], stopReason: "stop" } as any, false, mdTheme);

let caps: ReturnType<typeof getCapabilities>;
let dir: string;
const savedTmux = process.env.TMUX;
beforeAll(() => {
	delete process.env.TMUX;
	caps = getCapabilities();
	setCapabilities({ images: "kitty", trueColor: true, hyperlinks: true });
	dir = mkdtempSync(join(tmpdir(), "gr-index-"));
	writeFileSync(join(dir, "a.png"), Buffer.from(PNG, "base64"));
});
afterAll(() => {
	setCapabilities(caps);
	if (savedTmux !== undefined) process.env.TMUX = savedTmux;
});

async function start() {
	const { graphicRenderModule: graphicRender } = await import("../omp-lib/graphic-render/index.ts");
	const pi = fakePi();
	graphicRender(pi as any);
	const c = fakeCtx(dir);
	await pi.emit("session_start", { reason: "startup" }, c.ctx);
	return { pi, ...c };
}

let current: Awaited<ReturnType<typeof start>> | undefined;
afterEach(async () => {
	// End each instance, so the next test's hook is the only one.
	if (current) await current.pi.emit("session_shutdown", { reason: "quit" }, current.ctx);
	current = undefined;
});

describe("graphic-render on the real pi reply component", () => {
	it("draws a figure row for an <img> line (pi private-field contract)", async () => {
		current = await start();
		const view = reply('Here:\n\n<img src="a.png" alt="Dot">');
		expect(plain(view.render(80))).toContain("▣ Dot (loading)");
		await later();
		expect(current.setStatus).toHaveBeenCalled(); // repaint after the load
		expect(view.render(80).join("\n")).toContain("\x1b_G");
	});

	// GR2: repaint read ctx.ui again; a stale ctx threw inside a promise and pi could exit.
	// O34: on resume pi builds every reply first; only the newest 3 figures of the session load.
	it("loads only the 3 newest figures across all replies", async () => {
		current = await start();
		const replies = ["One", "Two", "Three", "Four"].map((alt) => reply(`<img src="a.png" alt="${alt}">`));
		for (const r of replies) r.render(80);
		await later(50);
		const text = replies.map((r) => plain(r.render(80)));
		expect(text[0]).toContain("▣ One (not loaded: older)");
		for (const t of text.slice(1)) expect(t).not.toContain("not loaded");
	});

	// O37: the shared cache must not hold pictures of rows that dropped theirs.
	it("keeps no more than 3 finished pictures in its cache", async () => {
		for (const n of [1, 2, 3, 4]) writeFileSync(join(dir, `c${n}.png`), Buffer.from(PNG, "base64"));
		current = await start();
		for (const n of [1, 2, 3, 4]) {
			reply(`<img src="c${n}.png" alt="C${n}">`).render(80);
			await later(30);
		}
		// c1 left the cache, so a new row for it must load it again.
		expect(plain(reply('<img src="c1.png" alt="Again">').render(80))).toContain("▣ Again (loading)");
	});

	it("repaints with the ui it captured, even when ctx is stale", async () => {
		current = await start();
		const errors: unknown[] = [];
		const onError = (e: unknown) => errors.push(e);
		process.on("unhandledRejection", onError);
		reply('<img src="a.png" alt="Dot">').render(80);
		current.goStale();
		await later();
		process.off("unhandledRejection", onError);
		expect(errors).toEqual([]);
		expect(current.setStatus).toHaveBeenCalled();
	});

	it("does not repaint or read settings after session_shutdown", async () => {
		current = await start();
		const view = reply('<img src="a.png" alt="Dot">');
		const { pi, ctx, setStatus } = current;
		await pi.emit("session_shutdown", { reason: "new" }, ctx);
		current = undefined;
		pi.breakSettings();
		setStatus.mockClear();
		expect(() => view.render(80)).not.toThrow();
		await later();
		expect(setStatus).not.toHaveBeenCalled();
	});

	// F89: a load that ends after shutdown must not repaint with the old session's ui.
	it("does not repaint when a load that started before session_shutdown ends after it", async () => {
		current = await start();
		const { pi, ctx, setStatus } = current;
		reply('<img src="a.png" alt="Dot">').render(80); // the load starts now
		await pi.emit("session_shutdown", { reason: "new" }, ctx);
		current = undefined;
		setStatus.mockClear();
		await later();
		expect(setStatus).not.toHaveBeenCalled();
	});

	// R16: the hook slot was never cleared.
	it("leaves new replies to pi after session_shutdown", async () => {
		const { pi, ctx } = await start();
		await pi.emit("session_shutdown", { reason: "quit" }, ctx);
		expect(plain(reply('<img src="a.png" alt="Dot">').render(80))).not.toContain("▣");
	});

	// R5: a pi update that renames a private field must not break every reply.
	it("keeps pi's reply when its private fields change", async () => {
		current = await start();
		const view = reply("Before.");
		// pi's own code still has the field; only a reader outside pi sees it as gone.
		let slots = (view as any).markdownSlots;
		Object.defineProperty(view, "markdownSlots", {
			get() {
				if (new Error().stack?.split("\n")[2]?.includes("assistant-message.js")) return slots;
				throw new Error("renamed in a pi update");
			},
			set(value) {
				slots = value;
			},
		});
		expect(() => view.updateContent({ role: "assistant", content: [{ type: "text", text: 'After.\n\n<img src="a.png">' }], stopReason: "stop" } as any)).not.toThrow();
		expect(plain(view.render(80))).toContain("After.");
	});
});
