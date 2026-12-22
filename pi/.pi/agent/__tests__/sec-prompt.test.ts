/**
 * /sec masked prompt. The value never shows on screen, and it never goes
 * through the main editor (no editor history).
 *
 * - render shows one dot per character and the count, never the value.
 * - Typed keys, Backspace and bracketed paste edit the value.
 * - Enter with < 6 characters shows an error (short values cannot be
 *   redacted, see MIN_FORM). Enter with >= 6 calls done(value).
 * - Esc calls done(undefined).
 */
import { describe, it, expect, vi } from "vitest";
import { SecretPrompt } from "../sec-lib/prompt.ts";

// The real installed pi-tui Input (paste, keys), as in footer.test.ts.
async function installed(name: string, entry: string) {
	const { readdirSync } = await import("node:fs");
	const { homedir } = await import("node:os");
	const { join } = await import("node:path");
	const mise = join(homedir(), ".local/share/mise/installs/npm-earendil-works-pi-coding-agent/latest/node_modules/.mise");
	const dir = readdirSync(mise).find((n) => n.startsWith(`@earendil-works+${name}@`))!;
	return import(join(mise, dir, "node_modules/@earendil-works", name, entry));
}
vi.mock("@earendil-works/pi-tui", () => installed("pi-tui", "dist/index.js"));

const VALUE = "s3cr3t-Value_42";

function make() {
	const got: { v?: string | undefined; called: boolean } = { called: false };
	const p = new SecretPrompt("Secret for GH_TOKEN", (v: string | undefined) => Object.assign(got, { v, called: true }));
	return { p, got };
}
const type = (p: SecretPrompt, s: string) => [...s].forEach((c) => p.handleInput(c));
const screen = (p: SecretPrompt) => p.render(80).join("\n");

describe("SecretPrompt", () => {
	it("shows dots and the count, never the value", () => {
		const { p } = make();
		type(p, VALUE);
		expect(screen(p)).not.toContain("s3cr3t");
		expect(screen(p)).toContain("•".repeat(VALUE.length));
		expect(screen(p)).toContain(`${VALUE.length}`);
		expect(screen(p)).toContain("GH_TOKEN");
	});

	it("takes a bracketed paste and drops the newline at the end", () => {
		const { p, got } = make();
		p.handleInput(`\x1b[200~${VALUE}\n\x1b[201~`);
		expect(screen(p)).not.toContain("s3cr3t");
		p.handleInput("\r");
		expect(got).toEqual({ v: VALUE, called: true });
	});

	it("removes a character with Backspace", () => {
		const { p, got } = make();
		type(p, `${VALUE}x`);
		p.handleInput("\x7f");
		p.handleInput("\r");
		expect(got.v).toBe(VALUE);
	});

	it("refuses fewer than 6 characters and shows why", () => {
		const { p, got } = make();
		type(p, "abc");
		p.handleInput("\r");
		expect(got.called).toBe(false);
		expect(screen(p)).toMatch(/6/);
	});

	it("cancels with Esc", () => {
		const { p, got } = make();
		type(p, VALUE);
		p.handleInput("\x1b");
		expect(got).toEqual({ v: undefined, called: true });
	});

	describe("paste key (Ctrl+V)", () => {
		const CTRL_V = "\x16";
		function withClipboard(read: () => Promise<string | null>) {
			const got: { v?: string | undefined; called: boolean } = { called: false };
			let renders = 0;
			const p = new SecretPrompt("Secret for K", (v: string | undefined) => Object.assign(got, { v, called: true }), {
				isPasteKey: (d) => d === CTRL_V,
				readClipboard: read,
				requestRender: () => void renders++,
			});
			return { p, got, renders: () => renders };
		}

		it("inserts the clipboard text masked, drops the newline, and draws again", async () => {
			const { p, got, renders } = withClipboard(async () => `${VALUE}\n`);
			await p.handleInput(CTRL_V);
			expect(screen(p)).toContain(`(${VALUE.length})`);
			expect(screen(p)).not.toContain("s3cr3t");
			expect(renders()).toBeGreaterThan(0);
			p.handleInput("\r");
			expect(got.v).toBe(VALUE);
		});

		it("shows a message when the clipboard is empty", async () => {
			const { p } = withClipboard(async () => null);
			await p.handleInput(CTRL_V);
			expect(screen(p)).toContain("(0)");
			expect(screen(p)).toMatch(/clipboard is empty/i);
		});

		it("shows a message when the clipboard read fails", async () => {
			const { p } = withClipboard(async () => {
				throw new Error("wl-paste missing");
			});
			await p.handleInput(CTRL_V);
			expect(screen(p)).toMatch(/cannot read the clipboard/i);
		});

		it("inserts nothing after the prompt is closed", async () => {
			let release!: (s: string) => void;
			const { p, got } = withClipboard(() => new Promise((r) => (release = r)));
			const pending = p.handleInput(CTRL_V);
			p.handleInput("\x1b");
			release(VALUE);
			await pending;
			expect(got).toEqual({ v: undefined, called: true });
			expect(screen(p)).toContain("(0)");
		});

		it("ignores the paste key when no clipboard reader is given", () => {
			const { p } = make();
			p.handleInput(CTRL_V);
			expect(screen(p)).toContain("(0)");
		});
	});

	it("keeps each line inside the width", () => {
		const { p } = make();
		type(p, "x".repeat(300));
		for (const line of p.render(40)) expect(line.length).toBeLessThanOrEqual(40);
	});
});
