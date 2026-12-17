// tla-gate check: snapshot the spec files, then run everystate on that snapshot.
// The fixtures use the gate's own model, so the extension checks its own design.
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { Guard } from "../tla-gate-lib/config.ts";
import { runCheck, snapshot } from "../tla-gate-lib/check.ts";

const model = join(dirname(fileURLToPath(import.meta.url)), "../tla-gate-lib/model/TlaGate.tla");

const cfg = (k: number, m: number, batchAware: boolean) =>
	`SPECIFICATION Spec\nCONSTANTS\n  K = ${k}\n  MaxMessages = ${m}\n  BatchAware = ${batchAware ? "TRUE" : "FALSE"}\n  TranslateIsSpec = ${batchAware ? "TRUE" : "FALSE"}\nINVARIANTS TypeOK NoUncheckedCodeWrite\nCHECK_DEADLOCK FALSE\n`;

function guard(config: string): Guard {
	const cwd = mkdtempSync(join(tmpdir(), "tla-gate-check-"));
	mkdirSync(join(cwd, "specs"));
	copyFileSync(model, join(cwd, "specs/TlaGate.tla"));
	writeFileSync(join(cwd, "specs/TlaGate.cfg"), config);
	return { name: "TlaGate", spec: join(cwd, "specs/TlaGate.tla"), config: join(cwd, "specs/TlaGate.cfg"), code: ["src/**"] };
}

describe("snapshot", () => {
	it("holds every .tla and .cfg file of the spec folder", () => {
		const g = guard(cfg(2, 2, true));
		writeFileSync(join(dirname(g.spec), "Helper.tla"), "---- MODULE Helper ----\n====\n");
		expect(Object.keys(snapshot(g).files).sort()).toEqual(["Helper.tla", "TlaGate.cfg", "TlaGate.tla"]);
	});

	it("gets a new hash when a spec file changes, and keeps it for other files", () => {
		const g = guard(cfg(2, 2, true));
		const first = snapshot(g).hash;
		expect(snapshot(g).hash).toBe(first);
		writeFileSync(join(dirname(g.spec), "README.md"), "notes");
		expect(snapshot(g).hash).toBe(first);
		writeFileSync(g.config, cfg(2, 2, false));
		expect(snapshot(g).hash).not.toBe(first);
	});
});

describe("runCheck", () => {
	it("passes the batch-aware gate", async () => {
		const r = await runCheck(snapshot(guard(cfg(2, 2, true))));
		expect(r.status, r.message).toBe("ok");
		expect(r.distinct).toBeGreaterThan(1000);
	});

	it("finds the race in the naive gate, with a trace", async () => {
		const r = await runCheck(snapshot(guard(cfg(2, 2, false))));
		expect(r.status).toBe("invariant");
		expect(r.name).toBe("NoUncheckedCodeWrite");
		expect(r.trace?.length).toBeGreaterThan(1);
	});

	// The model's `seen`: a pass is for the files that the check read.
	it("checks the snapshot, not the files on disk", async () => {
		const g = guard(cfg(2, 2, true));
		const snap = snapshot(g);
		writeFileSync(g.spec, "this is not TLA+");
		const r = await runCheck(snap);
		expect(r.status).toBe("ok");
		expect(snapshot(g).hash).not.toBe(snap.hash);
	});

	it("reports a parse error", async () => {
		const g = guard(cfg(2, 2, true));
		writeFileSync(g.spec, "---- MODULE TlaGate ----\nBroken ==\n====\n");
		const r = await runCheck(snapshot(g));
		expect(r.status).toBe("error");
		expect(r.message).toBeTruthy();
	});

	it("stops at the timeout", async () => {
		const started = Date.now();
		const r = await runCheck(snapshot(guard(cfg(3, 3, true))), { timeoutMs: 300 });
		expect(r.status).toBe("timeout");
		expect(Date.now() - started).toBeLessThan(5000);
	});

	it("stops when the signal aborts", async () => {
		const ac = new AbortController();
		setTimeout(() => ac.abort(), 200);
		const r = await runCheck(snapshot(guard(cfg(3, 3, true))), { signal: ac.signal });
		expect(r.status).toBe("aborted");
	});
});
