/**
 * /sec extension wiring. Uses the real installed pi bash tool and /bin/bash.
 *
 * - /sec NAME asks with the masked prompt, stores the value, limits core
 *   dumps, and tells the model the variable name (never the value).
 * - The bash override gives $SEC_NAME to a call that names it. The result,
 *   stream updates and the full-output temp file show only [sec:NAME].
 * - tool_result redacts other tools. /sec -d removes. A value after the
 *   name is refused.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { existsSync, readFileSync } from "node:fs";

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

import register from "../extensions/sec.ts";
import { getStore } from "../sec-lib/store.ts";

const KEY = "s3cr3t-Value_42";
const B64 = Buffer.from(KEY).toString("base64");

function fakePi() {
	const tools: Record<string, any> = {};
	const commands: Record<string, any> = {};
	const handlers: Record<string, Function> = {};
	const messages: any[] = [];
	const notes: string[] = [];
	const renderers: Record<string, Function> = {};
	let limits = 0;
	const pi = {
		registerMessageRenderer: (t: string, r: Function) => (renderers[t] = r),
		registerTool: (t: any) => (tools[t.name] = t),
		registerCommand: (n: string, o: any) => (commands[n] = o),
		on: (ev: string, h: Function) => (handlers[ev] = h),
		sendMessage: (m: any, o: any) => messages.push({ m, o }),
	};
	/** ctx whose masked prompt receives the given keys. */
	const ctx = (keys: string[]) => ({
		hasUI: true,
		ui: {
			notify: (t: string) => notes.push(t),
			custom: async (factory: Function) => {
				let out: unknown;
				const kb = { matches: (d: string, id: string) => id === "app.clipboard.pasteImage" && d === "\x16" };
				const c = factory({ requestRender() {} }, {}, kb, (v: unknown) => (out = v));
				for (const k of keys) await c.handleInput(k);
				return out;
			},
		},
	});
	register(pi as any, { limitCore: () => void limits++, readClipboard: async () => `${KEY}\n` });
	/** The screen lines of a message, as pi draws it with the registered renderer. */
	const draw = (m: any) => {
		const theme = { fg: (_c: string, s: string) => s, bold: (s: string) => s };
		const c = renderers[m.customType]?.(m, { expanded: false, outputPad: 1 }, theme);
		return c ? c.render(120).map((l: string) => l.trimEnd()).filter(Boolean) : undefined;
	};
	return { tools, commands, handlers, messages, notes, ctx, draw, limits: () => limits };
}

const add = (f: ReturnType<typeof fakePi>, name = "K") =>
	f.commands.cc.handler(name, f.ctx([`\x1b[200~${KEY}\x1b[201~`, "\r"]));

beforeEach(() => getStore().clear());

describe("/sec command", () => {
	it("stores the value from the masked prompt and tells the model only the name", async () => {
		const f = fakePi();
		await add(f);
		expect(getStore().get("K")).toBe(KEY);
		expect(f.limits()).toBe(1);
		const note = JSON.stringify(f.messages);
		expect(note).toContain("$SEC_K");
		expect(note).not.toContain(KEY);
		expect(f.messages[0].o).toEqual({ deliverAs: "nextTurn" });
	});

	it("takes the value from the clipboard on pi's paste key", async () => {
		const f = fakePi();
		await f.commands.cc.handler("K", f.ctx(["\x16", "\r"]));
		expect(getStore().get("K")).toBe(KEY);
	});

	it("shows the shell text of the note as written (no inline math)", async () => {
		const f = fakePi();
		await add(f, "TEST");
		const { Markdown } = await import("@earendil-works/pi-tui");
		const plain = new Proxy({}, { get: () => (s: string) => s }) as any;
		// Same call as pi's custom-message.js:92.
		const md = new Markdown(f.messages[0].m.content, 0, 0, plain, { color: (s: string) => s });
		const shown = md.render(400).join(" ").replace(/\x1b\[[0-9;]*m/g, "");
		expect(shown).toContain('"$SEC_TEST"');
		expect(shown).toContain('<(printf %s "$SEC_TEST")');
	});

	describe("note on screen", () => {
		it("draws one line for an added secret, and no extra notice", async () => {
			const f = fakePi();
			await add(f, "TEST");
			expect(f.draw(f.messages[0].m)).toEqual([" secret $SEC_TEST injected"]);
			expect(f.notes.join()).not.toMatch(/Stored/);
		});

		it("draws one line for a removed secret", async () => {
			const f = fakePi();
			await add(f, "A");
			await f.commands.cc.handler("-d A", f.ctx([]));
			expect(f.draw(f.messages[1].m)).toEqual([" secret $SEC_A removed"]);
			expect(f.notes.join()).not.toMatch(/Removed/);
		});

		it("draws one line for an older note with no details", () => {
			const f = fakePi();
			const old = { customType: "sec", content: "Secret TEST is in memory. In bash, use ...", display: true };
			expect(f.draw(old)).toEqual([" secret $SEC_TEST injected"]);
		});
	});

	it("stores nothing when the prompt is cancelled", async () => {
		const f = fakePi();
		await f.commands.cc.handler("K", f.ctx(["a", "\x1b"]));
		expect(getStore().names()).toEqual([]);
		expect(f.messages).toEqual([]);
	});

	it("refuses a value after the name", async () => {
		const f = fakePi();
		await f.commands.cc.handler(`K ${KEY}`, f.ctx([]));
		expect(getStore().names()).toEqual([]);
		expect(f.notes.join()).toMatch(/prompt/);
	});

	it("removes with -d and lists names only", async () => {
		const f = fakePi();
		await add(f, "A");
		await add(f, "B");
		await f.commands.cc.handler("-d A", f.ctx([]));
		await f.commands.cc.handler("", f.ctx([]));
		expect(getStore().names()).toEqual(["B"]);
		expect(f.notes.at(-1)).toContain("SEC_B");
		expect(f.notes.join()).not.toContain(KEY);
	});
});

describe("bash override", () => {
	it("gives the secret to the call and redacts result, updates and temp file", async () => {
		const f = fakePi();
		await add(f);
		const updates: string[] = [];
		const cmd = [
			'yq ".t" <(printf "t: %s" "$SEC_K")',
			'printf %s "$SEC_K" | base64',
			"printenv SEC_K || echo no-env",
			"seq 1 3000", // more than the line limit: pi writes the full output to a temp file
		].join("; ");
		const r = await f.tools.bash.execute("id1", { command: cmd }, undefined, (u: any) => updates.push(JSON.stringify(u)), undefined);
		const text = r.content.map((c: any) => c.text).join("");
		expect(text).not.toContain(KEY);
		expect(text).not.toContain(B64);
		expect(updates.join()).not.toContain(KEY);
		const file = r.details?.fullOutputPath;
		expect(file && existsSync(file)).toBe(true);
		const full = readFileSync(file, "utf8");
		expect(full).toContain("[sec:K]\n[sec:K]\nno-env\n1\n");
		expect(full).not.toContain(KEY);
	});

	it("does not give the secret to a call that does not name it", async () => {
		const f = fakePi();
		await add(f);
		const r = await f.tools.bash.execute("id2", { command: "env | grep -c ^SEC_ || true" }, undefined, undefined, undefined);
		expect(r.content[0].text.trim()).toBe("0");
	});
});

describe("tool_result backstop", () => {
	it("redacts the result of another tool", async () => {
		const f = fakePi();
		await add(f);
		const patch = await f.handlers.tool_result({ toolName: "read", content: [{ type: "text", text: `k=${KEY}` }] }, {});
		expect(patch).toEqual({ content: [{ type: "text", text: "k=[sec:K]" }] });
	});
});
