// Esc and a compaction, on the real server. The end of a compaction comes from Roam's view, for each client.
import assert from "node:assert/strict";
import { test } from "node:test";
import { slowTool } from "./fixture.ts";
import { open } from "./live.mjs";
import { until } from "./terminal.mjs";

const START = "Roam compacts the conversation.";
const NONE = "A compaction on Roam ended without a summary.";
const summaries = async ({ peer }) => (await peer.history()).filter((e) => e.kind === "pi.compaction").length;
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/** A session with something to compact. `esc()`: the key; `s.own`: how many times pi got it; `s.cancels`: the task ids of the calls. */
async function long(t, script, options) {
	const s = await open(t, script, { compactMs: 20_000, ...options });
	// 1 at a time: Roam takes 2 messages that wait in 1 run, with 1 answer.
	for (const [i, text] of ["a", `long ${"y ".repeat(60000)}`, "b"].entries()) {
		await s.peer.submit(text, "followUp", crypto.randomUUID());
		const words = JSON.stringify(script[i]);
		// The long text takes its time on a busy machine. A history has it all, so only after the run.
		const answered = async () => !s.running() && s.inbox() === 0 && JSON.stringify(await s.peer.history()).includes(words);
		await until(`answer ${i + 1}`, answered, 60_000);
	}
	await until("idle", () => !s.session.isStreaming, 60_000);
	const branch = s.live.link.branch(s.live.link.main());
	const { cancelCompaction } = branch;
	Object.assign(s, { own: 0, cancels: [], branch });
	branch.cancelCompaction = (task) => {
		s.cancels.push(task);
		return cancelCompaction(task);
	};
	s.editor.onEscape = () => s.own++;
	s.esc = () => s.editor.onEscape();
	s.notices.length = 0;
	return s;
}
const ANSWERS = ["ONE", "TWO", "THREE"];

test("Esc cancels the compaction of another client, only while it goes on", async (t) => {
	const s = await long(t, ANSWERS);
	s.esc();
	assert.deepEqual([s.own, s.cancels.length], [1, 0]);
	const done = s.peer.branch(s.peer.main()).compact();
	await until("the start", () => s.count(START) === 1);
	s.esc();
	assert.equal(s.own, 1);
	await until("the end", () => s.count(NONE) === 1);
	await done;
	s.esc();
	assert.deepEqual([s.own, s.cancels.length, await summaries(s), s.notices], [2, 1, 0, [START, NONE]]);
});

test("Esc in a run with a compaction is pi's own Esc; a cancel lets the run go on", async (t) => {
	const s = await long(t, [...ANSWERS, slowTool]);
	void s.session.prompt("run");
	await until("the tool", () => s.running() && s.session.isStreaming);
	s.peer.branch(s.peer.main()).compact().catch(() => {}); // the test ends first
	await until("the start", () => s.count(START) === 1);
	s.esc();
	assert.deepEqual([s.own, s.cancels], [1, []]);
	let live;
	await s.peer.onView(({ docs }) => (live = docs["pi.live"]));
	await until("the view", () => live);
	const { run, compactions } = live;
	await s.branch.cancelCompaction(compactions[0].taskId);
	await until("the end", () => s.count(NONE) === 1);
	assert.equal(live.run.taskId, run.taskId);
});

test("Esc means the compaction of that moment, not the next one", async (t) => {
	const s = await long(t, ANSWERS);
	const see = (...ids) => s.agent.see(s.live.link.main(), { entries: [], docs: { "pi.live": { compactions: ids.map((taskId) => ({ taskId })) } } });
	see(901);
	s.esc();
	see(902);
	await until("the call", () => s.cancels.length === 1);
	assert.deepEqual(s.cancels, [901]);
	see(903, 904); // the one that goes on is the first
	s.esc();
	await until("the call", () => s.cancels.length === 2);
	assert.equal(s.cancels[1], 903);
});

test("Esc while the session changes: it cancels the compaction of the old one", async (t) => {
	const s = await long(t, ANSWERS);
	s.peer.branch(s.peer.main()).compact().catch(() => {}); // the test can end first
	await until("the start", () => s.count(START) === 1);
	const { promise, resolve } = Promise.withResolvers();
	s.live.link.makeSession = () => promise;
	const done = s.enter("/new");
	s.esc();
	await until("the call", () => s.cancels.length === 1);
	resolve();
	await done;
});

for (const [when, ms] of [["at once", 0], ["after the notice of its start", 700]])
	test(`/compact, then Esc ${when}: the screen tells the end 1 time`, async (t) => {
		const s = await long(t, ANSWERS);
		const done = s.enter("/compact");
		await until("the compaction", () => s.agent.compaction !== undefined);
		await pause(ms);
		s.esc();
		await done;
		await until("the end", () => s.count(NONE) === 1);
		await pause(700);
		assert.deepEqual([s.notices, s.own, await summaries(s)], [ms ? [START, NONE] : [NONE], 0, 0]);
	});

test("Esc of a person who may only read: a notice, and the compaction goes on", async (t) => {
	const s = await long(t, ANSWERS, { role: "viewer", compactMs: 4000 });
	const done = s.peer.branch(s.peer.main()).compact();
	await until("the start", () => s.count(START) === 1);
	s.esc();
	await until("the notice", () => s.count("Roam did not cancel the compaction: you may only read this session") === 1);
	await done;
	assert.equal(await summaries(s), 1);
});

test("Esc without a connection: the notice, and no call", async (t) => {
	const s = await long(t, ANSWERS);
	s.peer.branch(s.peer.main()).compact().catch(() => {}); // the test ends first
	await until("the start", () => s.count(START) === 1);
	s.proxy.refuse = true;
	s.proxy.cut();
	await s.lost();
	s.esc();
	assert.deepEqual([s.own, s.cancels, s.count("No connection to Roam.")], [1, [], 1]);
	s.proxy.refuse = false;
	await s.again();
});
