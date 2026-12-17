// Smoke test for the pinned model checker (everystate, WASM build).
// Behavior: the engine passes a correct spec and finds the bug in a broken one.
// It uses the Charge example that ships with the everystate package.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { check } from "../tla-gate-lib/node_modules/everystate/wasm/everystate.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const pkg = join(here, "../tla-gate-lib/node_modules/everystate");
const example = join(pkg, "skills/formal-verification/example");
const read = (f: string) => readFileSync(join(example, f), "utf8");

describe("tla-gate engine (everystate)", () => {
	it("is the pinned version 0.4.12", () => {
		const version = JSON.parse(readFileSync(join(pkg, "package.json"), "utf8")).version;
		expect(version).toBe("0.4.12");
	});

	it("passes the correct Charge spec", () => {
		const { result } = check({ root: "Charge", modules: { Charge: read("Charge.tla") }, config: read("Charge.cfg") });
		expect(result.status).toBe("ok");
		expect(result.exit).toBe(0);
		expect(result.distinct).toBeGreaterThan(1);
	});

	it("finds the double charge in the broken Charge spec, with a trace", () => {
		const { result } = check({ root: "Charge", modules: { Charge: read("Charge.tla") }, config: read("ChargeBroken.cfg") });
		expect(result.status).toBe("invariant");
		expect(result.name).toBe("ChargedAtMostOnce");
		expect(result.exit).not.toBe(0);
		expect(result.trace?.length).toBeGreaterThan(1);
	});
});
