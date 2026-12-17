// The design model of the tla-gate extension (tla-gate-lib/model/TlaGate.tla).
// Behavior: pi pre-checks the tool calls of one message one at a time, then runs
// the allowed calls together. A naive gate that only checks "spec passed" lets a
// code write happen on a spec that changed in the same message.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { check } from "../tla-gate-lib/engine.ts";

const here = dirname(fileURLToPath(import.meta.url));
const lib = join(here, "../tla-gate-lib");
const model = join(lib, "model");
const cli = join(lib, "node_modules/everystate/bin/everystate.mjs");
const read = (f: string) => readFileSync(join(model, f), "utf8");
const run = (cfg: string) => check({ root: "TlaGate", modules: { TlaGate: read("TlaGate.tla") }, config: read(cfg) }).result;

describe("tla-gate model", () => {
	it("has a TLA+ translation that matches the PlusCal algorithm", () => {
		const r = spawnSync(process.execPath, [cli, "pcal", "--check", join(model, "TlaGate.tla")], { encoding: "utf8" });
		expect(r.status, r.stdout + r.stderr).toBe(0);
	});

	it("naive gate: a code write happens on an unchecked spec", () => {
		const result = run("TlaGateNaive.cfg");
		expect(result.status).toBe("invariant");
		expect(result.name).toBe("NoUncheckedCodeWrite");
	});

	// Batch-aware gate: in one message, it does not allow both a spec edit and a code edit.
	it("batch-aware gate: no code write on an unchecked spec", () => {
		const result = run("TlaGate.cfg");
		expect(result.status, result.message).toBe("ok");
		expect(result.distinct).toBeGreaterThan(1000);
	}, 30_000);

	// tlc_check with translate writes the PlusCal translation into the spec file,
	// then checks it. A gate that counts it as a plain check lets a code write
	// happen on a spec that the translation changed in the same message.
	it("translate counted as a check: a code write happens on an unchecked spec", () => {
		const result = run("TlaGateTranslateNaive.cfg");
		expect(result.status).toBe("invariant");
		expect(result.name).toBe("NoUncheckedCodeWrite");
	});

	it("the main config counts translate as a spec write", () => {
		expect(read("TlaGate.cfg")).toMatch(/TranslateIsSpec = TRUE/);
	});

	// A gate that blocks every code edit also passes the test above. This one shows
	// that code writes still happen with the batch-aware gate.
	it("batch-aware gate still lets a code write happen", () => {
		const result = run("TlaGateReach.cfg");
		expect(result.status).toBe("invariant");
		expect(result.name).toBe("NoCodeWrite");
	});
});
