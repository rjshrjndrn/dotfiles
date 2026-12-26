// sec: after each way to print a value, no file, log or frame has it. The control has no port, so the same scan must find it.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { VALUES } from "./sec-scan.ts";

type Counts = Record<string, number>;
async function run(MODE: "port" | "control") {
	const base = mkdtempSync(join(tmpdir(), "sec-scan-"));
	try {
		const ROOT = join(base, "root");
		const OUTSIDE = join(base, "outside");
		for (const folder of [join(ROOT, "tmp"), OUTSIDE]) mkdirSync(folder, { recursive: true });
		for (const [name, value] of Object.entries(VALUES)) writeFileSync(join(OUTSIDE, name), value);
		const log = openSync(join(ROOT, "log"), "a");
		const args = [...process.execArgv.filter((arg) => !arg.startsWith("--test")), fileURLToPath(new URL("./sec-scan.ts", import.meta.url))];
		const child = spawn(process.execPath, args, { env: { ...process.env, MODE, ROOT, OUTSIDE, TMPDIR: join(ROOT, "tmp"), NODE_TEST_CONTEXT: undefined }, stdio: ["ignore", log, log] });
		const code = await new Promise((resolve) => child.on("close", resolve));
		closeSync(log);
		const text = readFileSync(join(ROOT, "log"), "utf8");
		assert.equal(code, 0, text.slice(-2000));
		const result = JSON.parse(readFileSync(join(OUTSIDE, "table.json"), "utf8")) as { table: Record<string, Counts & { done: string }>; total: Counts; sent: number };
		if (process.env.SEC_SCAN_OUT) writeFileSync(`${process.env.SEC_SCAN_OUT}-${MODE}.json`, JSON.stringify(result, null, 1));
		// The 2 cases whose result does not tell that the command had the value: it writes this file, which is not in the scan.
		const had = (name: string) => (existsSync(join(OUTSIDE, `had ${name}`)) ? readFileSync(join(OUTSIDE, `had ${name}`), "utf8") : "nothing");
		assert.equal(had("subagent"), VALUES.K.repeat(2), "the main agent and its subagent had the value");
		assert.equal(had("late print"), VALUES.K, "the command had the value after the end of its call");
		return { ...result, log: text };
	} finally {
		rmSync(base, { recursive: true });
	}
}

test("the scan: 0 finds with the port, in each case and place", async () => {
	const { table, total, sent, log } = await run("port");
	for (const [name, { done, ...counts }] of Object.entries(table)) {
		for (const [place, count] of Object.entries(counts)) assert.equal(count, 0, `${name}: ${place}`);
		// The late one prints nothing, and the result of a subagent is in its own conversation: `run` proves these.
		if (!["late print", "subagent"].includes(name)) assert.match(done, /\[sec:/, `${name}: the command had the value`);
	}
	for (const [place, count] of Object.entries(total)) assert.equal(count, 0, `at the end: ${place}`);
	assert.equal(sent, 11, "the frames of the person who gives the values, and of the commands in which he types 3: the scan can read a frame");
	for (const value of Object.values(VALUES)) assert.ok(!log.includes(value));
});

test("the control: without the port, the same scan finds the value", async () => {
	const { table, total } = await run("control");
	for (const [name, counts] of Object.entries(table)) if (name !== "late print") assert.ok(Object.values(counts).some((count) => Number(count) > 0), name);
	for (const place of ["store", "output files", "log", "frames", "views", "requests"]) assert.ok(total[place] > 0, place);
	assert.ok(table["big output"]["output files"] > 0);
});
