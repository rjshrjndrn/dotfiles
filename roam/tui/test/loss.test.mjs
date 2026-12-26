// A lost connection on the real server, through a proxy that cuts, freezes, or loses one call or answer.
import assert from "node:assert/strict";
import diagnostics from "node:diagnostics_channel";
import { test } from "node:test";
import { slowTool, TREE } from "./fixture.ts";
import { AGAIN, open, UNCONFIRMED } from "./live.mjs";
import { until } from "./terminal.mjs";

for (const [how, lose] of [
	["a cut", (proxy) => proxy.cut()],
	["a freeze", (proxy) => (proxy.up = proxy.down = false)],
])
	test(`${how}: found in time, and 3 prompts of another client show 1 time each`, async (t) => {
		const s = await open(t, ["ONE", "TWO", "THREE", "FOUR", slowTool]);
		await s.session.prompt("mine");
		s.proxy.refuse = true;
		lose(s.proxy);
		const start = performance.now();
		await s.lost();
		assert.ok(performance.now() - start < 10_000); // without the heartbeat: 45 s
		for (const [n, text] of ["a", "b", "c"].entries()) {
			await s.send(text);
			await until("the answer", async () => (await s.onRoam()).length === n + 2 && !s.running());
		}
		s.proxy.cut();
		s.proxy.refuse = false;
		await s.again();
		assert.deepEqual(s.shown(), ["mine", "a", "b", "c"]);
		assert.equal(s.session.isStreaming, false);
		await s.send("slow");
		await until("the run", () => s.session.isStreaming);
		s.proxy.cut();
		await s.again(2);
		await until("the run is shown again", () => s.session.isStreaming);
		await s.session.abort();
		assert.equal(s.session.isStreaming, false);
		await until("the other client sees the end", () => !s.running());
		assert.deepEqual(s.shown(), ["mine", "a", "b", "c", "slow"]);
	});

test("a lost answer: Roam has the text 1 time, the editor has it, and a notice says so", async (t) => {
	const s = await open(t, ["ONE", "TWO"]);
	await s.session.prompt("first");
	s.type("draft");
	s.proxy.down = false;
	void s.session.prompt("second");
	await until("Roam has it", async () => (await s.onRoam()).length === 2 && !s.running());
	s.proxy.cut();
	await s.again();
	assert.equal(s.count(UNCONFIRMED), 1);
	assert.equal(s.typed(), "second\n\ndraft");
	assert.deepEqual([s.shown(), s.unsent()], [["first", "second"], []]);
	assert.deepEqual(await s.onRoam(), ["first", "second"]);
});
test("a lost answer in a run: a notice also shows the text in Roam's queue", async (t) => {
	const s = await open(t, [slowTool, "TWO"]);
	void s.session.prompt("slow");
	await until("the run", () => s.running() && s.session.isStreaming && s.unsent().length === 0);
	s.proxy.down = false;
	await s.session.prompt("steers", { streamingBehavior: "steer" });
	await until("the queue", () => s.inbox() === 1);
	s.proxy.cut();
	await s.again();
	await until("the run is shown again", () => s.session.isStreaming);
	assert.equal(s.count('Roam has 1 messages in its queue: "steers". Do not send them again.'), 1);
	assert.deepEqual([s.count(UNCONFIRMED), s.typed(), s.inbox()], [1, "steers", 1]);
	await s.peer.abort();
	assert.deepEqual(await s.onRoam(), ["slow"]);
});
test("a lost call: Roam does not have the text; after Enter, it has it 1 time", async (t) => {
	const s = await open(t, ["ONE", "TWO"]);
	await s.session.prompt("first");
	s.proxy.up = false;
	void s.session.prompt("second");
	await new Promise((r) => setTimeout(r, 100));
	s.proxy.cut();
	await s.again();
	assert.deepEqual([s.typed(), s.count(UNCONFIRMED), await s.onRoam()], ["second", 1, ["first"]]);
	for (const sent of [["first"], ["first", "second"]]) {
		s.type("");
		await s.session.prompt("second");
		assert.deepEqual(await s.onRoam(), sent); // the first Enter sends nothing
		s.typed();
	}
	assert.deepEqual([await s.onRoam(), s.shown()], [["first", "second"], ["first", "second"]]);
	assert.equal(s.session.isStreaming, false);
});
test("Enter in the cut: refused, the text stays, and Roam gets nothing", async (t) => {
	const s = await open(t, ["ONE"]);
	s.proxy.refuse = true;
	s.proxy.cut();
	await s.lost();
	await s.session.prompt("in the wait");
	assert.equal(s.count("No connection to Roam."), 1);
	s.proxy.refuse = false;
	await s.again();
	await new Promise((r) => setTimeout(r, 200));
	assert.deepEqual([s.typed(), s.count(UNCONFIRMED), await s.onRoam()], ["in the wait", 0, []]);
});
const REFUSED = "There was no connection to Roam: an Enter or key in that time did nothing.";
const EXPORT = "Not in pi-roam yet: /export";
test("a refusal before the new attach is on the new screen too, 1 time, and not after the next one", async (t) => {
	let s;
	// The new screen starts here, before pi-roam tells "Connected again.".
	const early = (api) => api.on("session_start", () => s?.enter("/export"));
	s = await open(t, ["ONE"], { factories: [early] });
	const after = () => s.notices.slice(s.notices.findLastIndex((text) => text === AGAIN) + 1);
	s.proxy.refuse = true;
	s.proxy.cut();
	await s.lost();
	for (const n of [1, 2, 3, 4, 5]) await s.session.prompt(`text ${n}`);
	s.editor.onEscape = () => {};
	s.editor.onEscape();
	await s.enter("/tree words");
	assert.deepEqual(s.notices.slice(-7), [...Array(6).fill("No connection to Roam."), "/tree takes no words."], "at once");
	s.proxy.refuse = false;
	await s.again();
	assert.deepEqual(after(), [REFUSED, "/tree takes no words.", EXPORT]);
	assert.equal(s.count(EXPORT), 1);
	s.proxy.cut();
	await s.again(2);
	assert.deepEqual(after(), [EXPORT]);
	assert.deepEqual(await s.onRoam(), []);
});
test("a token that Roam does not accept after the cut: the loop ends with today's text", async (t) => {
	const s = await open(t, ["ONE"]);
	s.proxy.expired = true;
	s.proxy.cut();
	await assert.rejects(s.ended, /^Error: Roam closed the connection. Check --url and PI_ROAM_TOKEN.$/);
	assert.equal(s.count(AGAIN), 0);
});
test("a move by another client in the cut: the new main shows, and the program does not end", async (t) => {
	const s = await open(t, ["ONE", "TWO"], { plugins: [TREE] });
	await s.session.prompt("first");
	const at = await s.peer.newest();
	await s.session.prompt("second");
	let moved = false;
	void s.moved.then(() => (moved = true));
	s.proxy.refuse = true;
	s.proxy.cut();
	await s.lost();
	const key = await s.peer.tree.move({ from: s.peer.main(), at });
	await until("the move", () => s.peer.main() === key);
	s.proxy.refuse = false;
	await s.again();
	assert.deepEqual([s.shown(), moved], [["first"], false]);
	await until("the tree", () => s.agent.hasTree);
	await s.session.prompt("on the new branch");
	assert.deepEqual(s.shown(), ["first", "on the new branch"]);
	await s.peer.tree.move({ from: "1", at });
	await until("a move on an open connection ends it", () => moved);
});
test("leak: each connection of 2 new attaches goes to Roam, and no model is asked", async (t) => {
	const s = await open(t, ["ONE", "TWO"]);
	const places = new Set();
	const watch = ({ socket }) => {
		socket.on("connectionAttempt", (address, port) => places.add(`${address}:${port}`));
		socket.on("lookup", (_error, _address, _family, host) => places.add(host));
	};
	diagnostics.subscribe("net.client.socket", watch);
	t.after(() => diagnostics.unsubscribe("net.client.socket", watch));
	for (const n of [1, 2]) {
		s.proxy.cut();
		await s.again(n);
		await s.session.prompt(`after ${n}`);
	}
	const roam = [s.roam.url, s.proxy.url].map((url) => new URL(url).host);
	assert.deepEqual([...places].sort(), roam.sort());
	assert.equal(s.blockedCalls(), 0);
	assert.deepEqual(s.shown(), ["after 1", "after 2"]);
});
