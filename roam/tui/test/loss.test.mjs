// A lost connection on the real server, through a proxy that cuts, freezes, or loses one call or answer.
import assert from "node:assert/strict";
import diagnostics from "node:diagnostics_channel";
import { test } from "node:test";
import { stayConnected } from "../src/connection.mjs";
import { attach } from "../src/link.mjs";
import { messagesOf } from "../src/mirror.mjs";
import { slowTool, startRoam, TREE } from "./fixture.ts";
import { startProxy } from "./proxy.mjs";
import { openTerminal, said, until } from "./terminal.mjs";

const LOST = "The connection to Roam is lost. Trying again.";
const AGAIN = "Connected again.";
const UNCONFIRMED =
	"Roam did not confirm 1 messages. They can still come. Look in the session before you send them again.";

/** A server, another client on it, and a terminal behind the proxy. */
async function open(t, script, options) {
	const roam = await startRoam(script, options);
	const proxy = await startProxy(roam.url);
	const peer = await attach(roam);
	let view;
	await peer.onView((v) => (view = v));
	let over = false;
	const connect = async () => {
		if (over) throw Object.assign(new Error("the test is over"), { refused: true });
		return attach({ ...roam, url: proxy.url, heartbeat: { ping: 200, close: 600 }, timeout: 2000 });
	};
	const link = await connect();
	const terminal = await openTerminal(link);
	const ended = stayConnected({ link, connect, terminal, pause: (ms) => new Promise((r) => setTimeout(r, ms / 10)) });
	t.after(async () => {
		over = true;
		proxy.close();
		await ended.catch(() => {});
		await terminal.close();
		peer.close();
		await roam.close();
	});
	const count = (text) => terminal.notices.filter((n) => n === text).length;
	return Object.assign(terminal, {
		...{ roam, proxy, peer, ended, count },
		send: (text) => peer.submit(text, "followUp", crypto.randomUUID()),
		onRoam: async () => said((await peer.history()).flatMap(messagesOf)),
		shown: () => said(terminal.session.messages),
		running: () => view.docs["pi.live"]?.run !== undefined,
		inbox: () => view.docs["pi.inbox"]?.items?.length ?? 0,
		lost: (n = 1) => until("the loss", () => count(LOST) === n),
		again: (n = 1) => until("the new attach", () => count(AGAIN) === n),
	});
}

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
		assert.ok(performance.now() - start < 2500);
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
