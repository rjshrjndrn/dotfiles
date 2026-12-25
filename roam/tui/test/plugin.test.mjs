// A command that needs the plugin, before Roam told if the server has it. Only Roam's word gives "no plugin".
import assert from "node:assert/strict";
import { test } from "node:test";
import { isServed } from "../src/link.mjs";
import { slowTool, TREE } from "./fixture.ts";
import { open as openLive } from "./live.mjs";
import { fork, select, until } from "./terminal.mjs";

const NO_LINK = "No connection to Roam.";
const NO_TREE = "This Roam server has no tree plugin.";
/** What Roam tells of the plugin comes to the terminal at `free`. */
async function open(t, script, options) {
	const { promise, resolve: free } = Promise.withResolvers();
	let isFree = false;
	const opened = (link) => {
		const { hasFork, tree } = link;
		link.hasFork = () => (isFree ? hasFork() : undefined);
		link.tree = {
			...tree,
			onBranches: (on) => promise.then(() => tree.onBranches(on)),
			isServed: () => (isFree ? tree.isServed() : undefined),
		};
	};
	const s = await openLive(t, script, { ...options, opened });
	return Object.assign(s, { free: () => free((isFree = true)) });
}
const idOf = (s, words) => s.session.getUserMessagesForForking().find(({ text }) => text === words).entryId;
const wait = (ms = 200) => new Promise((resolve) => setTimeout(resolve, ms));

test("/tree before the branches came: the select waits, and a text typed then is for the new branch", async (t) => {
	const s = await open(t, ["ONE", "TWO", "THREE"], { plugins: [TREE] });
	for (const text of ["first", "second"]) await s.session.prompt(text);
	const moved = select(s.session, idOf(s, "second"));
	await wait();
	const text = s.session.prompt("typed then");
	await wait();
	assert.deepEqual(s.notices, []);
	s.free();
	assert.equal((await moved).cancelled, false);
	await text;
	assert.deepEqual(s.shown(), ["first", "typed then"]);
});
test("/tree in a run, before the branches came: the run goes on until Roam told it, then it stops", async (t) => {
	const s = await open(t, ["ONE", slowTool], { plugins: [TREE] });
	await s.session.prompt("first");
	void s.session.prompt("slow");
	await until("the tool", () => s.agent.state.pendingToolCalls.size > 0 && s.unsent().length === 0);
	const moved = select(s.session, idOf(s, "slow"));
	await wait();
	assert.equal(s.running(), true);
	s.free();
	assert.equal((await moved).cancelled, false);
	assert.deepEqual([s.shown(), s.running()], [["first"], false]);
});
for (const plugins of [[TREE], []])
	test(`/tree in a run, ${plugins.length ? "the word comes late" : "without the plugin"}: a text and a command after the Enter wait for the select`, async (t) => {
		const s = await open(t, ["ONE", slowTool], { plugins });
		await s.session.prompt("first");
		void s.session.prompt("slow");
		await until("the tool", () => s.agent.state.pendingToolCalls.size > 0 && s.unsent().length === 0);
		const moved = select(s.session, idOf(s, "slow"));
		await wait();
		void s.session.prompt("typed then");
		const named = s.enter("/name new");
		await wait();
		assert.deepEqual([s.inbox(), s.live.link.name()], [0, "Demo"]);
		s.free();
		assert.equal((await moved).cancelled, plugins.length === 0);
		if (plugins.length === 0) {
			await until("the text in the run that goes on", () => s.inbox() === 1);
			assert.equal(s.running(), true);
			return s.peer.abort();
		}
		await named;
		await until("the text on the new branch", () => s.shown().length === 2);
		assert.deepEqual([s.shown(), s.live.link.name()], [["first", "typed then"], "new"]);
		await s.session.abort(); // the new branch also starts the slow tool
	});
test("/fork before Roam told if it has it: the command waits, then it copies", async (t) => {
	const s = await open(t, ["ONE", "TWO"], { plugins: [TREE] });
	for (const text of ["first", "second"]) await s.session.prompt(text);
	const forked = fork(s, idOf(s, "second"));
	await wait();
	s.free();
	assert.equal((await forked).cancelled, false);
	assert.deepEqual(s.shown(), ["first"]);
});
test("Roam never tells it: the notices say so, the run goes on, and nothing moves", async (t) => {
	const s = await open(t, ["ONE", slowTool], { plugins: [TREE] });
	await s.session.prompt("first");
	void s.session.prompt("slow");
	await until("the tool", () => s.agent.state.pendingToolCalls.size > 0 && s.unsent().length === 0);
	s.live.link.limit = 2000; // not sooner: a slow machine needs the time for the attach
	assert.deepEqual(await select(s.session, idOf(s, "slow")), { cancelled: true });
	assert.equal((await fork(s)).cancelled, true);
	const why = "it did not tell if it has the plugin";
	assert.deepEqual(s.notices, [`Roam did not move the session: ${why}`, `Roam did not open another session: ${why}`]);
	assert.deepEqual([s.running(), s.at()], [true, s.roam.session]);
	await s.peer.abort();
});
test("Esc while a select waits: it stops the run at once, and the select goes on", async (t) => {
	const s = await open(t, ["ONE", slowTool], { plugins: [TREE] });
	await s.session.prompt("first");
	void s.session.prompt("slow");
	await until("the tool", () => s.agent.state.pendingToolCalls.size > 0 && s.unsent().length === 0);
	const moved = select(s.session, idOf(s, "slow"));
	await wait();
	await s.session.abort();
	await until("the stop", () => !s.running());
	s.free();
	assert.equal((await moved).cancelled, false);
	assert.deepEqual(s.shown(), ["first"]);
});
for (const [state, is] of [
	[{ kind: "loading" }, undefined],
	[{ kind: "live" }, true],
	[{ kind: "failed", cause: { kind: "waiting", error: { code: "unavailable", message: "x.y is not served here" } } }, false],
	[{ kind: "failed", cause: { kind: "waiting", error: { code: "contract_mismatch", message: "x.y v1 does not match the served v2" } } }, false],
	[{ kind: "failed", cause: { kind: "waiting", error: { code: "unavailable", message: "waiting for z: it starts" } } }, undefined],
	[{ kind: "failed", cause: { kind: "transient", error: { code: "unavailable", message: "the link closed" } } }, undefined],
])
	test(`the state ${state.kind}, ${state.cause?.error.message ?? "no cause"}: served = ${is}`, () => assert.equal(isServed(state), is));
test("a server without the plugin says so, before and after the answer", async (t) => {
	const s = await open(t, ["ONE"], { plugins: [] });
	await s.session.prompt("first");
	const moved = select(s.session, idOf(s, "first"));
	await wait();
	assert.deepEqual(s.notices, []);
	s.free();
	await moved;
	await select(s.session, idOf(s, "first"));
	assert.deepEqual(s.notices, [NO_TREE, NO_TREE]);
});
test("a loss in the wait: the select ends, and no notice tells of a missing plugin", async (t) => {
	const s = await open(t, ["ONE"], { plugins: [TREE] });
	await s.session.prompt("first");
	const moved = select(s.session, idOf(s, "first"));
	await wait();
	let result;
	void moved.then((value) => (result = value));
	s.proxy.cut();
	await until("the end of the select", () => result);
	assert.deepEqual(result, { cancelled: true });
	await s.again();
	assert.equal(s.count(NO_TREE), 0);
	assert.ok(s.notices.some((text) => text.includes(NO_LINK)));
});
