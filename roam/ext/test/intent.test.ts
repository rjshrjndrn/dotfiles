// intent: each tool of the model gets an optional first field `i`. Only the transcript has its text.
import assert from "node:assert/strict";
import { test } from "node:test";
import { callAnswer, callsAnswer } from "@earendil-works/pi-roam/v1/testing";
import { intent } from "../src/intent.ts";
import { open, SPAWN, textOf } from "./open.ts";

const i = "Look at the word";
const ROAMS = ["read", "write", "edit", "bash", "codemode", "handoff", "reply"];

test("intent: the model may write `i`, and no tool gets it", async () => {
	const x = await open([
		callsAnswer([
			{ tool: "spy_strict", args: { i, word: "a" } },
			{ tool: "spy_strict", args: { word: "b" } },
			{ tool: "spy_own", args: { i: 7 } },
			{ tool: "spy_union", args: { a: "c" } },
			{ tool: "spy_repair", args: { i, words: "d e" } },
			{ tool: "bash", args: { i, command: "echo BASH-$((1+1))" } },
			{ tool: "bash", args: { command: "echo BASH-$((2+2))" } },
			{ tool: "codemode", args: { i, code: 'return (await tools.bash({ i: "nested", command: "echo NESTED-$((1+1))" })).output ?? "ran"' } },
		]),
		"done",
	]);
	try {
		await x.say("start");
		const { tools } = x.requests()[0];
		const schema = (name: string) => tools.find((tool) => tool.name === name)?.parameters;
		for (const name of ["read", "write", "edit", "bash", "codemode", "handoff", "spy_strict", "spy_repair"]) {
			assert.equal(Object.keys(schema(name).properties)[0], "i", name);
			assert.ok(!schema(name).required?.includes("i"), name);
		}
		assert.equal(schema("spy_strict").additionalProperties, false);
		assert.deepEqual(schema("spy_own").properties, { i: { type: "number" } });
		assert.ok(!JSON.stringify(schema("spy_union")).includes("intent"));

		const got = (await x.results()).map((result) => [result.toolName, result.isError, textOf(result).trim()]);
		const of = (name: string) => got.filter(([tool]) => tool === name).map(([, isError, text]) => [isError, text]).sort();
		assert.deepEqual(of("spy_strict"), [[false, 'GOT {"word":"a"}'], [false, 'GOT {"word":"b"}']]);
		assert.deepEqual(of("spy_own"), [[false, 'GOT {"i":7}']]);
		assert.deepEqual(of("spy_union"), [[false, 'GOT {"a":"c"}']]);
		assert.deepEqual(of("spy_repair"), [[false, 'GOT {"list":["d","e"]}']]);
		assert.deepEqual(of("bash"), [[false, "BASH-2"], [false, "BASH-4"]]);
		assert.equal(of("codemode")[0][0], false, JSON.stringify(of("codemode")));
		// The hooks of other plugins (a gate, a cleaner) see the arguments of the tool only.
		assert.deepEqual(x.calls().filter(({ name, args }) => name !== "spy_own" && args.i !== undefined), []);
		assert.ok(x.calls().some(({ args }) => args.command?.includes("NESTED")));
		// The transcript keeps it for the screens.
		assert.ok(JSON.stringify((await x.history()).find(({ kind }) => kind === "pi.assistant")).includes(i));
	} finally {
		await x.close();
	}
});

test("intent: a subagent has the field too, and its tool does not get it", async () => {
	// Both conversations use this script, each from its start.
	const x = await open([callAnswer("spy_strict", { i, word: "a" }), callAnswer("codemode", { code: SPAWN }), "done"]);
	try {
		await x.say("start");
		const own = x.link.main();
		const requests = x.requests().filter(({ conversation }) => conversation !== own);
		assert.ok(requests.length >= 2, "the subagent asked the model");
		const strict = requests[0].tools.find(({ name }) => name === "spy_strict");
		assert.equal(Object.keys(strict?.parameters.properties)[0], "i");
		const [result] = await x.results(requests[0].conversation);
		assert.equal(textOf(result), 'GOT {"word":"a"}');
		// The same tools in each request: the prompt cache stays.
		const [first, ...more] = x.requests().filter(({ conversation }) => conversation === own);
		assert.ok(more.length > 0);
		for (const request of more) assert.deepEqual(JSON.stringify(request.tools), JSON.stringify(first.tools));
	} finally {
		await x.close();
	}
});

test("intent: a tool or a registry with an unknown form stays as it is, with 1 line in the log", (t) => {
	const log = t.mock.method(console, "error", () => {});
	const broken = () => {
		throw new Error("no list");
	};
	const { wraps = [] } = intent("test", broken);
	const names = wraps.map((wrap) => wrap.kind === "tool" && wrap.tool);
	assert.deepEqual(names, ROAMS);
	const odd = { name: "read", get parameters() { return broken(); } } as never;
	for (const wrap of [wraps[0], wraps[0]]) assert.equal(wrap.kind === "tool" && wrap.wrap(odd), odd);
	assert.equal(log.mock.callCount(), 1);
});

test("intent: which tools get the field, and arguments that are no object", (t) => {
	const log = t.mock.method(console, "error", () => {});
	const tool = (name: string, more: object) => ({ name, parameters: { type: "object", properties: {} }, ...more }) as never;
	const list = [tool("offered", { direct: true }), tool("only_scripts", {}), tool("bash", { direct: true })];
	const { wraps = [] } = intent("test", () => [{ value: { name: "other", tools: list } }, { value: { name: "empty" } }]);
	assert.deepEqual(wraps.map((wrap) => wrap.kind === "tool" && wrap.tool), [...ROAMS, "offered"]);
	const made = (base: never) => (wraps[0].kind === "tool" ? wraps[0].wrap(base) : base);
	for (const args of ["text", null, undefined, ["i"]]) assert.deepEqual(made(list[0]).prepareArguments?.(args), args);
	const repair = tool("repair", { prepareArguments: (args: object) => ({ seen: Object.keys(args) }) });
	assert.deepEqual(made(repair).prepareArguments?.({ i, word: "a" }), { seen: ["word"] }, "the repair of the tool gets no `i`");
	const union = tool("union", { parameters: { anyOf: [] } });
	assert.equal(made(union), union);
	assert.equal(log.mock.callCount(), 0);
});
