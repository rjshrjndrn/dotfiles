/**
 * graphic-render index.ts where nothing draws kitty images (nvim :terminal,
 * leaked KITTY_WINDOW_ID): pi must show the text label, not keep empty rows.
 * Uses the real pi-tui, so getCapabilities() is what pi renders with.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
// If the tmux path runs, tmux looks ready for images (kitty client, passthrough on).
vi.mock("node:child_process", async (importOriginal) => ({
	...(await importOriginal<typeof import("node:child_process")>()),
	execFileSync: (_cmd: string, args: string[]) => (args.includes("allow-passthrough") ? "all" : "xterm-kitty xterm-kitty"),
}));

const KEYS = ["NVIM", "TMUX", "TERM", "TERM_PROGRAM", "KITTY_WINDOW_ID", "PI_IMAGE_PROTOCOL"] as const;
const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
const writes: string[] = [];
const realWrite = process.stdout.write;

function setEnv(env: Partial<Record<(typeof KEYS)[number], string>>) {
	for (const key of KEYS) {
		if (env[key] === undefined) delete process.env[key];
		else process.env[key] = env[key];
	}
}

const fakePi = () => ({
	on: () => {},
	registerEntryRenderer: () => {},
	appendEntry: () => {},
	getSettings: () => ({ terminal: {}, images: {} }),
});

async function load() {
	const tui = await import("@earendil-works/pi-tui");
	tui.resetCapabilitiesCache();
	expect(tui.getCapabilities().images).toBe(process.env.TMUX ? null : "kitty"); // pi's own choice before the extension
	const { graphicRenderModule } = await import("../omp-lib/graphic-render/index.ts");
	graphicRenderModule(fakePi() as any);
	return tui;
}

const PI_NVIM_IN_TMUX = { NVIM: "/run/user/1000/nvim.1.0", TMUX: "", TERM: "xterm-256color", TERM_PROGRAM: "tmux", KITTY_WINDOW_ID: "1" };

beforeEach(() => {
	writes.length = 0;
	process.stdout.write = ((chunk: unknown) => (writes.push(String(chunk)), true)) as typeof process.stdout.write;
});
afterEach(() => {
	process.stdout.write = realWrite;
	setEnv(saved as any);
});

describe("graphic-render where nothing draws kitty images", () => {
	it("does not start the tmux image path inside nvim with TMUX set", async () => {
		setEnv({ ...PI_NVIM_IN_TMUX, TMUX: "/tmp/tmux-1000/default,1,0", KITTY_WINDOW_ID: undefined });
		const tui = await load();
		expect(writes.join("")).not.toContain("\x1b[?1004h");
		expect(tui.getCapabilities().images).toBeNull();
	});

	it("turns images off for pi.nvim inside tmux", async () => {
		setEnv(PI_NVIM_IN_TMUX);
		const tui = await load();
		expect(tui.getCapabilities().images).toBeNull();
	});

	it("keeps images off after pi applies the settings overrides again", async () => {
		setEnv(PI_NVIM_IN_TMUX);
		const tui = await load();
		tui.setCapabilityOverrides({ hyperlinks: true });
		expect(tui.getCapabilities().images).toBeNull();
		tui.setCapabilityOverrides({});
	});

	it("keeps an explicit PI_IMAGE_PROTOCOL", async () => {
		setEnv({ ...PI_NVIM_IN_TMUX, PI_IMAGE_PROTOCOL: "kitty" });
		const tui = await load();
		expect(tui.getCapabilities().images).toBe("kitty");
	});
});
