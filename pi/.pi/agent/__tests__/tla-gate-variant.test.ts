// tlc_check {config}: run another .cfg next to the guard spec, e.g. a bug
// variant that must fail. The run reports the result and never unlocks edits,
// because only the guard's own config proves the design.
//   - a variant run gives PASS/FAIL with the variant name; code stays blocked
//   - config must be a .cfg file name in the spec folder, no path
//   - with no config file, the error shows the guard format
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("@earendil-works/pi-coding-agent", () => ({
	CONFIG_DIR_NAME: ".pi",
	isToolCallEventType: (name: string, e: { toolName: string }) => e.toolName === name,
}));
vi.mock("typebox", () => ({
	Type: { Object: (x: unknown) => x, Optional: (x: unknown) => x, String: () => ({}), Boolean: () => ({}) },
}));

import tlaGate from "../extensions/tla-gate.ts";

const SPEC =
	"---- MODULE Counter ----\nEXTENDS Integers\nVARIABLE x\nInit == x = 0\nNext == x' = (x + 1) % 4\nSpec == Init /\\ [][Next]_x\n" +
	"TypeOK == x \\in 0..3\nSmall == x < 2\n====\n";

function repo(withConfig = true) {
	const cwd = realpathSync(mkdtempSync(join(tmpdir(), "tla-gate-variant-")));
	for (const d of ["specs", "src/foo", ".pi"]) mkdirSync(join(cwd, d), { recursive: true });
	writeFileSync(join(cwd, "specs/Counter.tla"), SPEC);
	writeFileSync(join(cwd, "specs/Counter.cfg"), "SPECIFICATION Spec\nINVARIANT TypeOK\n");
	writeFileSync(join(cwd, "specs/CounterBug.cfg"), "SPECIFICATION Spec\nINVARIANT Small\n");
	writeFileSync(join(cwd, "specs/CounterAlt.cfg"), "SPECIFICATION Spec\nINVARIANT TypeOK\n");
	if (withConfig) {
		writeFileSync(
			join(cwd, ".pi/tla-gate.json"),
			JSON.stringify({ guards: [{ spec: "specs/Counter.tla", config: "specs/Counter.cfg", code: ["src/foo/**"] }] }),
		);
	}
	execFileSync("git", ["-C", cwd, "init", "-q"]);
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

describe("tlc_check {config}", () => {
	it("runs a bug variant, gives the trace, and keeps code blocked", async () => {
		const pi = boot(repo());
		expect(await pi.check({ config: "CounterBug.cfg" })).toMatch(/^FAIL Counter \(CounterBug\.cfg\): invariant Small.*Counterexample/s);
		pi.turn();
		expect(pi.call("write", WRITE)).toMatchObject({ block: true });
	});

	it("never unlocks edits, also when the variant passes", async () => {
		const pi = boot(repo());
		const out = await pi.check({ config: "CounterAlt.cfg" });
		expect(out).toMatch(/^PASS Counter \(CounterAlt\.cfg\)/);
		expect(out).toMatch(/does not unlock/);
		pi.turn();
		expect(pi.call("write", WRITE)).toMatchObject({ block: true });
	});

	it.each(["../Counter.cfg", "specs/CounterBug.cfg", "Counter.tla", "Nope.cfg"])("refuses config %s and runs nothing", async (config) => {
		const pi = boot(repo());
		expect(await pi.check({ config })).toMatch(/^config must be the name of a \.cfg file next to Counter\.tla/);
	});

	it("still unlocks edits with the guard's own config", async () => {
		const pi = boot(repo());
		expect(await pi.check()).toMatch(/^PASS Counter:/);
		pi.turn();
		expect(pi.call("write", WRITE)).toBeUndefined();
	});
});

describe("tlc_check with no config file", () => {
	it("shows the guard format", async () => {
		const pi = boot(repo(false));
		expect(await pi.check()).toMatch(/Add one at <repo>\/\.pi\/tla-gate\.json: \{"guards":\[\{"name".*"spec".*"config".*"code"/);
	});
});
