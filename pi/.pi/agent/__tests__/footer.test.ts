/**
 * One-line pi footer, from Omarchy's pi package (MIT), so macOS gets it too.
 *
 * - Footer: context tokens and %, tok/s of the last reply, model and thinking level.
 *   Above 70% the stats use the warning color, above 90% the error color.
 * - Editor top border: folder, git branch and session name on the right.
 * - tok/s starts at the first streamed token. Errors, aborts and replies
 *   shorter than 0.25 s keep the last value.
 * - One editor has the border and the @ fzf file search (was fuzzy-at.ts).
 *   pi keeps only the last setEditorComponent call, and the load order of
 *   extensions/ is A-Z on macOS but not on Linux btrfs.
 */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

// The real installed pi-tui, for the true text width of ANSI strings.
async function installed(name: string, entry: string) {
	const { readdirSync } = await import("node:fs");
	const { homedir } = await import("node:os");
	const { join } = await import("node:path");
	const mise = join(homedir(), ".local/share/mise/installs/npm-earendil-works-pi-coding-agent/latest/node_modules/.mise");
	const dir = readdirSync(mise).find((n) => n.startsWith(`@earendil-works+${name}@`))!;
	return import(join(mise, dir, "node_modules/@earendil-works", name, entry));
}
vi.mock("@earendil-works/pi-tui", () => installed("pi-tui", "dist/index.js"));
vi.mock("@earendil-works/pi-coding-agent", () => ({
	CustomEditor: class {
		borderColor = (s: string) => s;
		provider: any;
		renderTopBorder(width: number) { return "─".repeat(width); }
		setAutocompleteProvider(p: any) { this.provider = p; }
	},
}));

import { formatTokens, placeLabel, renderFooter, tokensPerSecond, topBorder } from "../footer-lib/footer.ts";
import register from "../extensions/footer.ts";

const CODES = { dim: "2", warning: "3", error: "1" } as const;
const fg = (color: keyof typeof CODES, text: string) => `\x1b[3${CODES[color]}m${text}\x1b[39m`;
const plain = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "");

const OPUS = { id: "claude-opus-5-5", provider: "anthropic", reasoning: true };
const state = (over: Partial<Parameters<typeof renderFooter>[0]> = {}) => ({
	context: { tokens: 12_345, percent: 45.04 },
	tps: 80.4,
	model: OPUS,
	thinkingLevel: "high",
	providerCount: 1,
	statuses: [] as [string, string][],
	...over,
});

describe("formatTokens", () => {
	it.each([
		[999, "999"],
		[1_000, "1.0K"],
		[1_500, "1.5K"],
		[12_345, "12K"],
		[999_999, "1000K"],
		[1_234_567, "1.2M"],
	])("%i -> %s", (n, text) => expect(formatTokens(n)).toBe(text));
});

describe("renderFooter", () => {
	it("puts stats on the left and the model on the right, in the full width", () => {
		const [line] = renderFooter(state(), 80, fg);
		expect(plain(line)).toBe(`12K (45.0%) • 80 tok/s${" ".repeat(36)}claude-opus-5-5 • high`);
		expect(plain(line)).toHaveLength(80);
	});

	it.each([
		[70, "dim"],
		[70.1, "warning"],
		[90, "warning"],
		[90.1, "error"],
	] as const)("colors the stats at %d%% with %s", (percent, color) => {
		const [line] = renderFooter(state({ context: { tokens: 1_000, percent } }), 80, fg);
		expect(line.startsWith(`\x1b[3${CODES[color]}m1.0K`)).toBe(true);
	});

	it("shows no stats without context tokens or tok/s", () => {
		const [line] = renderFooter(state({ context: undefined, tps: undefined }), 40, fg);
		expect(plain(line)).toBe(`${" ".repeat(18)}claude-opus-5-5 • high`);
	});

	it("shows 'thinking off', no level for a model without reasoning, and 'no-model'", () => {
		const off = renderFooter(state({ thinkingLevel: "off" }), 80, fg)[0];
		const none = renderFooter(state({ model: { ...OPUS, reasoning: false } }), 80, fg)[0];
		const missing = renderFooter(state({ model: undefined }), 80, fg)[0];
		expect(plain(off).endsWith("claude-opus-5-5 • thinking off")).toBe(true);
		expect(plain(none).endsWith(" claude-opus-5-5")).toBe(true);
		expect(plain(missing).endsWith(" no-model")).toBe(true);
	});

	it("adds the provider only with 2+ providers and enough room", () => {
		const wide = renderFooter(state({ providerCount: 2 }), 80, fg)[0];
		const narrow = renderFooter(state({ providerCount: 2 }), 50, fg)[0];
		expect(plain(wide).endsWith("(anthropic) claude-opus-5-5 • high")).toBe(true);
		expect(plain(narrow).endsWith(" claude-opus-5-5 • high")).toBe(true);
		expect(plain(narrow)).not.toContain("(anthropic)");
	});

	it("never goes past the width", () => {
		for (const width of [10, 25, 30]) {
			for (const line of renderFooter(state({ statuses: [["a", "x".repeat(50)]] }), width, fg)) {
				expect(plain(line).length).toBeLessThanOrEqual(width);
			}
		}
	});

	it("adds a second line with extension statuses, sorted by key", () => {
		const lines = renderFooter(state({ statuses: [["b", "B"], ["a", "A"]] }), 80, fg);
		expect(lines).toHaveLength(2);
		expect(lines[1]).toBe("A B");
		expect(renderFooter(state(), 80, fg)).toHaveLength(1);
	});
});

describe("placeLabel", () => {
	it("shows the folder under ~, the branch and the session name", () => {
		expect(placeLabel({ cwd: "/home/u/dotfiles", home: "/home/u", branch: "main", sessionName: "theme" }))
			.toBe("~/dotfiles (main) • theme");
	});

	it("leaves out a missing branch and name, and keeps the path without HOME", () => {
		expect(placeLabel({ cwd: "/home/u/dotfiles", home: "/home/u" })).toBe("~/dotfiles");
		expect(placeLabel({ cwd: "/srv/x", home: undefined, branch: null })).toBe("/srv/x");
	});
});

describe("topBorder", () => {
	const base = (w: number) => "─".repeat(w);
	const color = (s: string) => s;

	it("puts the place at the right end of the border", () => {
		const line = topBorder(60, "~/dotfiles (main)", base, color);
		expect(line).toBe(`${"─".repeat(40)} ~/dotfiles (main) ─`);
		expect(line).toHaveLength(60);
	});

	it("draws the plain border when less than 20 columns stay", () => {
		expect(topBorder(39, "~/dotfiles (main)", base, color)).toBe("─".repeat(39));
	});
});

describe("tokensPerSecond", () => {
	it("divides output tokens by seconds", () => expect(tokensPerSecond(2, 100)).toBe(50));
	it("ignores replies under 0.25 s", () => expect(tokensPerSecond(0.2, 100)).toBeUndefined());
	it("ignores replies without output tokens", () => expect(tokensPerSecond(2, 0)).toBeUndefined());
});

describe("footer extension", () => {
	afterEach(() => vi.restoreAllMocks());

	function load(opts: { hasUI?: boolean } = {}) {
		const handlers: Record<string, Function[]> = {};
		const pi: any = { on: (e: string, h: Function) => (handlers[e] ??= []).push(h), getThinkingLevel: () => "high" };
		register(pi);
		let footer: any;
		let editor: any;
		const ctx: any = {
			hasUI: opts.hasUI ?? true,
			ui: { setFooter: vi.fn((f) => (footer = f)), setEditorComponent: vi.fn((f) => (editor = f)) },
			sessionManager: { getCwd: () => `${process.env.HOME}/proj`, getSessionName: () => undefined },
			getContextUsage: () => ({ tokens: 1_000, percent: 10, contextWindow: 10_000 }),
			model: OPUS,
		};
		const emit = async (e: string, ev: any = {}) => { for (const h of handlers[e] ?? []) await h(ev, ctx); };
		const render = (width = 80) => footer(
			{ requestRender: vi.fn() },
			{ fg: (_c: string, t: string) => t },
			{
				getGitBranch: () => "main",
				onBranchChange: () => () => {},
				getAvailableProviderCount: () => 1,
				getExtensionStatuses: () => new Map(),
			},
		).render(width);
		return { ctx, emit, render, editor: () => editor({}, {}, {}) };
	}

	const reply = (stopReason = "stop", output = 100) => ({ message: { role: "assistant", stopReason, usage: { output } } });

	async function stream(emit: Function, ms: [number, number], end = reply()) {
		const now = vi.spyOn(performance, "now");
		await emit("message_start", { message: { role: "assistant" } });
		now.mockReturnValue(ms[0]);
		await emit("message_update");
		now.mockReturnValue(ms[1]);
		await emit("message_end", end);
	}

	it("sets the footer and the editor in a session with UI only", async () => {
		const ui = load();
		await ui.emit("session_start");
		expect(ui.ctx.ui.setFooter).toHaveBeenCalledOnce();
		expect(ui.ctx.ui.setEditorComponent).toHaveBeenCalledOnce();

		const headless = load({ hasUI: false });
		await headless.emit("session_start");
		expect(headless.ctx.ui.setFooter).not.toHaveBeenCalled();
	});

	it("shows context and tok/s from the first streamed token", async () => {
		const { emit, render } = load();
		await emit("session_start");
		await stream(emit, [1_000, 3_000]);
		expect(render()[0]).toMatch(/^1\.0K \(10\.0%\) • 50 tok\/s +claude-opus-5-5 • high$/);
	});

	it("keeps the last tok/s after an error or abort", async () => {
		const { emit, render } = load();
		await emit("session_start");
		await stream(emit, [1_000, 3_000]);
		await stream(emit, [5_000, 6_000], reply("error", 500));
		await stream(emit, [7_000, 8_000], reply("aborted", 500));
		expect(render()[0]).toContain("50 tok/s");
	});
});

describe("merged editor", () => {
	afterEach(() => vi.restoreAllMocks());

	async function session() {
		const handlers: Record<string, Function[]> = {};
		register({ on: (e: string, h: Function) => (handlers[e] ??= []).push(h), getThinkingLevel: () => "high" } as any);
		let footer: any;
		let editor: any;
		const ctx: any = {
			hasUI: true,
			ui: { setFooter: (f: any) => (footer = f), setEditorComponent: (f: any) => (editor = f) },
			sessionManager: { getCwd: () => `${process.env.HOME}/proj`, getSessionName: () => undefined },
			getContextUsage: () => undefined,
		};
		for (const h of handlers.session_start) await h({}, ctx);
		footer({ requestRender() {} }, { fg: (_c: string, t: string) => t }, {
			getGitBranch: () => "main",
			onBranchChange: () => () => {},
			getAvailableProviderCount: () => 1,
			getExtensionStatuses: () => new Map(),
		});
		return editor({}, {}, {});
	}

	it("draws the place in the top border", async () => {
		expect((await session()).renderTopBorder(60, 0)).toBe(`${"─".repeat(44)} ~/proj (main) ─`);
	});

	it("finds files for @ with fzf, and gives other text to pi's provider", async () => {
		const root = mkdtempSync(join(tmpdir(), "footer-at-"));
		mkdirSync(join(root, "src"));
		writeFileSync(join(root, "src", "hello.ts"), "");
		vi.spyOn(process, "cwd").mockReturnValue(root);

		const editor = await session();
		const original = { getSuggestions: vi.fn(async () => null), applyCompletion: vi.fn() };
		editor.setAutocompleteProvider(original);

		const found = await editor.provider.getSuggestions(["see @hel"], 0, 8);
		expect(found.prefix).toBe("@hel");
		expect(found.items.map((i: any) => i.value)).toContain("@src/hello.ts");
		expect(original.getSuggestions).not.toHaveBeenCalled();

		await editor.provider.getSuggestions(["plain"], 0, 5);
		expect(original.getSuggestions).toHaveBeenCalledOnce();
	});

	it("is the only extension that sets the editor, so load order does not matter", () => {
		const dir = join(__dirname, "..", "extensions");
		const setters = readdirSync(dir)
			.filter((f) => f.endsWith(".ts"))
			.filter((f) => readFileSync(join(dir, f), "utf8").includes("setEditorComponent("));
		expect(setters).toEqual(["footer.ts"]);
	});
});
