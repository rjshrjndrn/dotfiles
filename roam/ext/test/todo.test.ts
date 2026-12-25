// todo: the list is the last `todo` result on the branch. No other memory.
import assert from "node:assert/strict";
import { mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { discoverAndLoadExtensions } from "@earendil-works/pi-coding-agent";
import { callAnswer, callsAnswer } from "@earendil-works/pi-roam/v1/testing";
import { DESCRIPTION, parameters } from "../src/todo.ts";
import { copyOfExt, EXT, open, SPAWN, textOf, until } from "./open.ts";
import { TREE } from "../../tui/test/fixture.ts";

const todo = (args: object) => callAnswer("todo", args);
const view = todo({ op: "view" });
const LIST = "Todo 1/3\nTasks\n  [x] a\n  [>] b\n  [ ] c";
type Roam = Awaited<ReturnType<typeof open>>;
const lists = async (x: Roam, key?: string) => (await x.results(key)).filter(({ toolName }) => toolName === "todo").map(textOf);
const last = async (x: Roam, key?: string) => (await lists(x, key)).at(-1);

test("todo: init, done, an error, and calls in 1 message", async () => {
	const calls = (...list: object[]) => callsAnswer(list.map((args) => ({ tool: "todo", args })));
	const x = await open([
		...[view, todo({ op: "init", items: ["a", "b", "c"] }), todo({ op: "done", task: "a" }), todo({ op: "done", task: "x" }), view, "one"],
		// Each call gets the list of the calls before it in the message.
		calls({ op: "init", items: ["p", "q"] }, { op: "done", task: "p" }, { op: "init", list: "odd" }, { op: "append", items: ["r"] }),
		// More entries than 1 page of a read.
		callsAnswer(Array.from({ length: 110 }, () => ({ tool: "spy_strict", args: { word: "w" } }))),
		...[callAnswer("codemode", { code: 'return await tools.todo({ op: "view" })' }), view, "two"],
	]);
	try {
		await x.say("first");
		const got = await x.results();
		assert.deepEqual(got.map(textOf), [
			...["Todo: empty", "Todo 0/3\nTasks\n  [>] a\n  [ ] b\n  [ ] c", LIST],
			...[`Error: Unknown task "x". Open tasks: "b", "c"\n\n${LIST}`, LIST],
		]);
		assert.deepEqual(got.map(({ isError }) => isError), [false, false, false, true, false]);
		// The screen reads the list here.
		assert.deepEqual(got[2].details.phases[0].tasks.map(({ status }: { status: string }) => status), ["completed", "in_progress", "pending"]);
		await x.say("second");
		const list = "Todo 1/3\nTasks\n  [x] p\n  [>] q\n  [ ] r";
		const second = await lists(x);
		const expected = ["Todo 0/2\nTasks\n  [>] p\n  [ ] q", "Todo 1/2\nTasks\n  [x] p\n  [>] q", list];
		assert.deepEqual(expected.filter((text) => !second.slice(5, 9).includes(text)), []);
		assert.equal(second.at(-1), list);
		const script = (await x.results()).find(({ toolName }) => toolName === "codemode");
		assert.match(textOf(script), /todo is not|tools\.todo/);
	} finally {
		await x.close();
	}
});

test("todo: a call that another plugin blocks changes no list", async () => {
	const call = (args: object) => ({ tool: "todo", args });
	const x = await open([callsAnswer([call({ op: "init", items: ["a"] }), call({ op: "init", items: ["x"], phase: "BLOCKED" }), call({ op: "append", items: ["b"] })]), view, "end"]);
	try {
		await x.say("start");
		const list = "Todo 0/2\nTasks\n  [>] a\n  [ ] b";
		assert.deepEqual((await lists(x)).slice(2), [list, list]);
	} finally {
		await x.close();
	}
});

test("todo: the list after a worker stop, a move and a copy", async () => {
	const done = (task: string) => todo({ op: "done", task });
	const x = await open(
		[todo({ op: "init", items: ["a", "b", "c"] }), "made", done("a"), "marked a", done("b"), "marked b", view, "end"],
		[EXT, TREE],
	);
	try {
		const newest = async () => (await x.history()).at(-1).id;
		await x.say("make a list");
		const made = await newest();
		await x.say("mark a");
		const marked = await newest();
		const worker = x.worker();
		process.kill(worker);
		await until("the end of the worker", () => !x.alive(worker));
		await x.say("mark b");
		assert.notEqual(x.worker(), worker);
		const both = "Todo 2/3\nTasks\n  [x] a\n  [x] b\n  [>] c";
		assert.equal(await last(x), both);

		const main = x.link.main();
		const move = async (at: number) => {
			const key = await x.link.tree.move({ from: main, at });
			await until("the move", () => x.link.main() === key);
		};
		await move(made);
		await x.say("mark a on a new branch");
		assert.equal(await last(x), LIST);
		await move(marked);
		await x.say("mark b on a new branch");
		assert.equal(await last(x), both);

		await until("the copy", () => x.link.hasFork());
		const copy = await x.on((await x.link.fork({ from: main, at: marked }, x.roam.model)).id);
		await copy.say("mark b in a copy");
		assert.equal(await last(copy as never), both);
		assert.equal(await last(x), both);
	} finally {
		await x.close();
	}
});

test("todo: after a compaction the list is there, but not in the text of the model", async () => {
	// The model's answers count from the start again after the compaction.
	const x = await open(["hello", todo({ op: "append", items: ["STEP"] }), "ok"]);
	try {
		await x.say("one");
		await x.say("two");
		assert.equal(await last(x), "Todo 0/1\nTasks\n  [>] STEP");
		await x.say("long ".repeat(20_000));
		await x.link.compact();
		await until("the compaction", async () => (await x.history()).some(({ kind }) => kind === "pi.compaction"));
		await x.say("three");
		const after = x.requests().at(-2)?.messages.filter(({ role }) => role !== "system");
		assert.ok(!JSON.stringify(after).includes("STEP"), "the model has only the summary");
		assert.equal(await last(x), 'Error: Duplicate task "STEP"\n\nTodo 0/1\nTasks\n  [>] STEP');
	} finally {
		await x.close();
	}
});

test("todo: a subagent has the tools of its parent, and its calls change only its own list", async () => {
	// A copy with other tools would lose the prompt cache of its parent.
	const copy = SPAWN.replace("once: true", 'once: true, context: "fork"');
	const append = todo({ op: "append", items: ["c"] });
	const x = await open([todo({ op: "init", items: ["a", "b"] }), "made", callAnswer("codemode", { code: copy }), append, "done"]);
	try {
		await x.say("start");
		await x.say("spawn");
		const main = String(x.link.main());
		const child = x.requests().find(({ conversation }) => conversation !== main) ?? assert.fail("no subagent");
		const parent = x.requests().find(({ conversation }) => conversation === main);
		assert.ok(parent?.tools.some(({ name }) => name === "todo"));
		assert.deepEqual(child.tools, parent.tools);
		// The subagent is first. The parent adds the same step after it, and that is no duplicate.
		for (const key of [child.conversation, main]) assert.equal(await last(x, key), "Todo 0/3\nTasks\n  [>] a\n  [ ] b\n  [ ] c", key);
	} finally {
		await x.close();
	}
});

test("todo: without the user's library there is no tool, and the session works", async (t) => {
	const { plugin, agent } = copyOfExt(t);
	renameSync(join(agent, "omp-lib/todo.ts"), join(agent, "omp-lib/away.ts"));
	const x = await open([callAnswer("spy_strict", { i: "x", word: "a" }), "done"], [plugin]);
	try {
		await x.say("start");
		await x.say("more");
		const { tools } = x.requests()[0];
		assert.ok(!tools.some(({ name }) => name === "todo"));
		assert.equal(textOf((await x.results())[0]), 'GOT {"word":"a"}');
		assert.equal(x.log().match(/roam\/ext todo: Cannot find module/g)?.length, 1);
	} finally {
		await x.close();
	}
});

test("todo: the model reads the words and the arguments of the pi extension", async (t) => {
	const folder = mkdtempSync(join(tmpdir(), "roam-ext-todo-"));
	t.after(() => rmSync(folder, { recursive: true }));
	const file = join(folder, "todo.ts");
	const module = join(EXT, "../../pi/.pi/agent/omp-lib/todo-module.ts");
	writeFileSync(file, `import { todoModule } from "${module}";\nexport default (pi) => todoModule(pi, {}, {});`);
	const { extensions, errors } = await discoverAndLoadExtensions([file], folder, folder);
	assert.deepEqual(errors, []);
	const theirs = extensions[0].tools.get("todo")?.definition;
	// Not on Roam: the tool `dolly`. Only on Roam: a compaction takes the list from the model, and a subagent has the tool.
	const words = (text = "") => text.replace(" (not dolly, which holds tasks across sessions)", "").replace(/\n- view gives the list again.*\n- No screen shows the list of a subagent\./, "");
	assert.notEqual(words(theirs?.description), theirs?.description);
	assert.notEqual(words(DESCRIPTION), DESCRIPTION);
	assert.equal(words(DESCRIPTION), words(theirs?.description));
	assert.deepEqual(parameters, JSON.parse(JSON.stringify(theirs?.parameters)));
});
