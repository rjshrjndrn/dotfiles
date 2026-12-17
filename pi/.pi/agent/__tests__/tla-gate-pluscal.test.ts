// tla-gate and PlusCal. The model checker reads only the TLA+ translation, so a
// PlusCal change without a new translation must not pass.
//   - stale or missing translation: tlc_check fails with a hint to translate
//   - tlc_check {translate: true}: writes the new translation into the .tla
//     file only, then checks it
//   - tlc_check {translate: true} is a spec edit for the batch rule
//     (model TlaGate.tla, TranslateIsSpec)
//   - plain TLA+ works as before
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { translatePlusCal } from "../tla-gate-lib/engine.ts";

vi.mock("@earendil-works/pi-coding-agent", () => ({
	CONFIG_DIR_NAME: ".pi",
	isToolCallEventType: (name: string, e: { toolName: string }) => e.toolName === name,
}));
vi.mock("typebox", () => ({
	Type: { Object: (x: unknown) => x, Optional: (x: unknown) => x, String: () => ({}), Boolean: () => ({}) },
}));

import tlaGate from "../extensions/tla-gate.ts";

const CFG = "SPECIFICATION Spec\nINVARIANT TypeOK\n";
const pluscal = (limit: number) =>
	"---- MODULE Counter ----\nEXTENDS Integers\n" +
	`(* --algorithm Counter\nvariables x = 0;\nbegin\n  Inc: while x < ${limit} do x := x + 1; end while;\nend algorithm *)\n` +
	"TypeOK == x \\in 0..3\n====\n";
const MISSING = pluscal(3); // PlusCal, no translation
const CURRENT = translatePlusCal(MISSING).output as string;
// The PlusCal says x < 5, the old translation still says x < 3.
// The old translation passes TypeOK, the new one does not.
const STALE = CURRENT.replace("while x < 3 do", "while x < 5 do");
const PLAIN = "---- MODULE Counter ----\nEXTENDS Integers\nVARIABLE x\nInit == x = 0\nNext == x' = (x + 1) % 4\nSpec == Init /\\ [][Next]_x\nTypeOK == x \\in 0..3\n====\n";

function repo(tla: string) {
	const cwd = realpathSync(mkdtempSync(join(tmpdir(), "tla-gate-pcal-")));
	for (const d of ["specs", "src/foo", ".pi"]) mkdirSync(join(cwd, d), { recursive: true });
	writeFileSync(join(cwd, "specs/Counter.tla"), tla);
	writeFileSync(join(cwd, "specs/Counter.cfg"), CFG);
	writeFileSync(
		join(cwd, ".pi/tla-gate.json"),
		JSON.stringify({ guards: [{ spec: "specs/Counter.tla", config: "specs/Counter.cfg", code: ["src/foo/**"] }] }),
	);
	execFileSync("git", ["-C", cwd, "init", "-q"]); // outside git, a lookup checks only the file's folder
	return cwd;
}

function boot(cwd: string) {
	const handlers: Record<string, Function> = {};
	let tool: { execute: Function } | undefined;
	tlaGate({ on: (e: string, h: Function) => (handlers[e] = h), registerTool: (t: { execute: Function }) => (tool = t) } as never);
	const ctx = { cwd, isProjectTrusted: () => true, hasUI: false };
	handlers.session_start({}, ctx);
	return {
		turn: () => handlers.turn_start({}, ctx),
		call: (toolName: string, input: Record<string, unknown>) => handlers.tool_call({ type: "tool_call", toolName, toolCallId: "t", input }, ctx),
		check: async (params: Record<string, unknown> = {}) => (await tool!.execute("id", params, undefined)).content[0].text as string,
	};
}

const WRITE = { path: "src/foo/a.ts", content: "export const a = 1;" };
const read = (cwd: string) => readFileSync(join(cwd, "specs/Counter.tla"), "utf8");

describe("tlc_check and PlusCal", () => {
	it("fails on a stale translation, with a hint, and keeps code blocked", async () => {
		const cwd = repo(STALE);
		const pi = boot(cwd);
		expect(await pi.check()).toMatch(/^FAIL Counter: .*Counter\.tla.*out of date.*translate: true/s);
		expect(pi.call("write", WRITE)).toMatchObject({ block: true });
		expect(read(cwd)).toBe(STALE);
	});

	it("fails on a missing translation, with a hint", async () => {
		const cwd = repo(MISSING);
		const pi = boot(cwd);
		expect(await pi.check()).toMatch(/^FAIL Counter: .*Counter\.tla.*no translation.*translate: true/s);
		expect(read(cwd)).toBe(MISSING);
	});

	it("with translate: true, writes only the .tla file, then passes", async () => {
		const cwd = repo(MISSING);
		const pi = boot(cwd);
		expect(await pi.check({ translate: true })).toMatch(/^PASS Counter/);
		expect(read(cwd)).toBe(CURRENT);
		expect(readFileSync(join(cwd, "specs/Counter.cfg"), "utf8")).toBe(CFG);
		expect(readdirSync(join(cwd, "specs")).sort()).toEqual(["Counter.cfg", "Counter.tla"]);
		pi.turn();
		expect(pi.call("write", WRITE)).toBeUndefined();
	});

	it("with translate: true, checks the new translation", async () => {
		const cwd = repo(STALE);
		const pi = boot(cwd);
		expect(await pi.check({ translate: true })).toMatch(/^FAIL Counter: invariant TypeOK/);
		expect(read(cwd)).toBe(translatePlusCal(STALE).output);
	});

	it("fails with the translator errors on broken PlusCal, and writes nothing", async () => {
		const broken = CURRENT.replace("end algorithm", "end algorithmX");
		const cwd = repo(broken);
		const pi = boot(cwd);
		expect(await pi.check({ translate: true })).toMatch(/^FAIL Counter: .*Counter\.tla.*algorithmX/s);
		expect(read(cwd)).toBe(broken);
	});

	it("checks plain TLA+ as before", async () => {
		const cwd = repo(PLAIN);
		const pi = boot(cwd);
		expect(pi.call("write", WRITE)).toMatchObject({ block: true });
		expect(await pi.check()).toMatch(/^PASS Counter/);
		expect(await pi.check({ translate: true })).toMatch(/^PASS Counter/);
		expect(read(cwd)).toBe(PLAIN);
		pi.turn();
		expect(pi.call("write", WRITE)).toBeUndefined();
	});
});

// Model TlaGate.tla with TranslateIsSpec = TRUE. As a plain check, the naive
// gate allows a code write on a spec that the translation changed (17 steps).
describe("tlc_check {translate: true} in the batch rule", () => {
	it("is blocked after a code edit in the same message", async () => {
		const pi = boot(repo(CURRENT));
		expect(await pi.check()).toMatch(/^PASS/);
		pi.turn();
		expect(pi.call("write", WRITE)).toBeUndefined();
		expect(pi.call("tlc_check", { translate: true })).toMatchObject({ block: true });
		expect(pi.call("tlc_check", {})).toBeUndefined();
	});

	it("blocks a code edit later in the same message", async () => {
		const pi = boot(repo(CURRENT));
		expect(await pi.check()).toMatch(/^PASS/);
		pi.turn();
		expect(pi.call("tlc_check", { translate: true })).toBeUndefined();
		expect(pi.call("write", WRITE)).toMatchObject({ block: true });
		pi.turn();
		expect(pi.call("write", WRITE)).toBeUndefined();
	});
});
