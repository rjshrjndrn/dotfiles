// All ports together: each one works beside the others, with and without the tree plugin, and each one can be off.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { fileURLToPath } from "node:url";
import { callAnswer, callsAnswer } from "@earendil-works/pi-roam/v1/testing";
import { TREE } from "../../tui/test/fixture.ts";
import { copyOfExt, EXT, open, textOf, until } from "./open.ts";
import { PROVE, secretsOf, sha } from "./secrets.ts";

const PORTS = { intent: undefined, todo: "todo", "skill-filter": "skill_search", acm: "acm_recall", sec: undefined, lsp: undefined, "web-fetch": undefined, prediction: undefined };
const GATE = fileURLToPath(new URL("../../tla-gate/", import.meta.url));
const LSP_SERVER = fileURLToPath(new URL("./lsp-server.mjs", import.meta.url));
const CUT = 300; // The characters of 1 message of lsp.
type Port = keyof typeof PORTS;
const VALUE = "hunter2-FAKE-9f8e7d6c5b4a";

/** Runs 1 round with a call for each port. `off`: the ports whose line is deleted in worker.ts. */
async function works(t: TestContext, more: string[], off: Port[] = []) {
	const { plugin, file } = copyOfExt(t);
	const lines = readFileSync(join(plugin, "worker.ts"), "utf8").split("\n");
	const kept = lines.filter((line) => !off.some((port) => new RegExp(`^\\t+"?${port}"?[:,]`).test(line)));
	assert.equal(kept.length, lines.length - off.length);
	writeFileSync(join(plugin, "worker.ts"), kept.join("\n"));
	const settings = JSON.parse(readFileSync(file("pi/.pi/agent/settings.json"), "utf8"));
	Object.assign(settings.lsp.servers.typescript, { command: process.execPath, args: [LSP_SERVER, file("log")] });
	writeFileSync(file("pi/.pi/agent/settings.json"), JSON.stringify(settings));
	const i = "See the numbers";
	const calls = [
		{ tool: "bash", args: { i, command: `echo "$SEC_K"; ${PROVE}; printf '0123456789%.0s' $(seq 2000)` } },
		{ tool: "spy_strict", args: { i, word: "a" } },
		{ tool: "write", args: { i, path: file("a.ts"), content: "error: wrong" } },
		// lsp shortens this message inside the value.
		{ tool: "write", args: { i, path: file("b.ts"), content: `error: ${"x".repeat(CUT - 9)} ${VALUE}` } },
		...(off.includes("skill-filter") ? [] : [{ tool: "skill_search", args: { i, query: "notes" } }]),
	];
	const x = await open([callsAnswer(calls), "one", "two"], [plugin, ...more], (home) => {
		mkdirSync(join(home, ".agents/skills/memory"), { recursive: true });
		writeFileSync(join(home, ".agents/skills/memory/SKILL.md"), "---\nname: memory\ndescription: Old notes\n---\nBODY\n");
	});
	const secrets = await secretsOf(x.roam);
	try {
		if (off.includes("sec")) await assert.rejects(secrets.put("K", VALUE), /do not work here/);
		else await secrets.put("K", VALUE);
		await x.say("start");
		const worker = x.worker();
		process.kill(worker);
		await until("the end of the worker", () => !x.alive(worker));
		await x.say("after a stop of the worker");
		const requests = x.requests();
		const [first] = requests;
		const has = (port: Port) => !off.includes(port);
		for (const [port, tool] of Object.entries(PORTS)) if (tool) assert.equal(first.tools.some(({ name }) => name === tool), has(port as Port), port);
		// Without the port, the spy's `web_fetch` is there: it has no `url`.
		assert.equal("url" in first.tools.find(({ name }) => name === "web_fetch")?.parameters.properties, has("web-fetch"));
		// The field `i` is in the tools of the other ports too.
		for (const { name, parameters } of first.tools) if (!/^spy_(own|union)$/.test(name)) assert.equal("i" in parameters.properties, has("intent"), name);
		for (const { tools } of requests) assert.equal(JSON.stringify(tools), JSON.stringify(first.tools), "the same tools in the same order");
		// The last request: at a high load, Roam can send the first one before its worker has the skill list.
		assert.equal(JSON.stringify(requests.at(-1)?.messages).includes("1 skill is hidden"), has("skill-filter"));
		assert.equal(JSON.stringify(requests.at(-1)?.messages).includes("<next>X</next>"), has("prediction"));
		const results = requests.at(-1)?.messages.filter(({ role }) => role === "toolResult") ?? [];
		const text = (name: string) => textOf(results.find(({ toolName }) => toolName === name));
		assert.equal(text("bash").length < 2000, has("acm"));
		assert.ok(text("bash").startsWith(has("sec") ? `[sec:K]\n${sha(VALUE)}` : `\n${sha("")}`));
		assert.equal(text("spy_strict"), has("intent") ? 'GOT {"word":"a"}' : text("spy_strict"));
		assert.equal(/\[lsp\] typescript: .*1 errors, .*\n1:3 error wrong$/m.test(text("write")), has("lsp"));
		const cut = textOf(results.filter(({ toolName }) => toolName === "write")[1]);
		assert.equal(/x (.*)$/.exec(cut)?.[1], has("lsp") ? (has("sec") ? "[sec:K]" : VALUE.slice(0, 8)) : undefined, "no part of a value");
		if (has("skill-filter")) assert.match(text("skill_search"), /^memory \(score/);
		assert.equal(x.log(), "");
	} finally {
		secrets.close();
		await x.close();
	}
}

test("all ports together, alone and with the tree plugin", async (t) => {
	await works(t, []);
	await works(t, [TREE]);
});
for (const port of Object.keys(PORTS) as Port[]) test(`all ports without ${port}: its line is deleted`, (t) => works(t, [], [port]));

test("the tools of acm: 4 are in each request, and a script finds the other 4", async () => {
	const x = await open([callAnswer("codemode", { code: "return JSON.stringify(Object.keys(tools))" }), "one"], [EXT, TREE, GATE]);
	try {
		await x.say("start");
		const ofAcm = (names: string[]) => names.filter((name) => name.startsWith("acm_")).sort();
		assert.deepEqual(ofAcm(x.requests()[0].tools.map(({ name }) => name)), ["acm_map", "acm_pin", "acm_recall", "acm_slide"]);
		const inScript = textOf((await x.results())[0]);
		assert.deepEqual(ofAcm(JSON.parse(inScript.slice(inScript.indexOf("["), inScript.lastIndexOf("]") + 1))), ["acm_clear", "acm_collect_garbage", "acm_forget", "acm_save_memory"]);
		assert.equal(x.log(), "");
	} finally {
		await x.close();
	}
});
