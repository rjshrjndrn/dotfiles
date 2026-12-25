// A call that Roam never answers, on a good link (../../model/Fork.tla: Ends, Stays).
import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { inTime } from "../src/connection.mjs";
import { attach } from "../src/link.mjs";
import { startRoam, TREE } from "./fixture.ts";
import { AGAIN, open } from "./live.mjs";
import { startProxy } from "./proxy.mjs";
import { fork, select, until } from "./terminal.mjs";

const NO_ANSWER = "Roam did not open another session: it gave no answer in 2 s";
const unknown = (command) => `Result of ${command} unknown. See /resume: an empty session can exist.`;
/** The short limit is only for the silent call: on a busy machine, a good call can be slow. inTime reads it after the call. */
const shorten = (link, ms) => {
	link.limit = ms;
	queueMicrotask(() => (link.limit = undefined));
};
const newestOf = (link) => link.branch(link.main());
const secondPrompt = (s) => s.session.getUserMessagesForForking()[1].entryId;
const START = {
	"/resume": (s) => s.enter("/resume B"),
	"/new": (s) => s.enter("/new"),
	"/clone": (s) => fork(s),
	"/fork": (s) => fork(s, secondPrompt(s)),
};
// [command, the call, its place, the notice]
const CALLS = [
	["/resume", "sessions", (s) => s.live.link, NO_ANSWER],
	["/new", "choice", (s) => s.agent, NO_ANSWER],
	["/new", "folder", (s) => s.live.link, NO_ANSWER],
	["/new", "makeSession", (s) => s.live.link, unknown("/new")],
	["/clone", "newest", (s) => newestOf(s.live.link), NO_ANSWER],
	["/clone", "fork", (s) => s.live.link, unknown("/clone")],
	["/fork", "folder", (s) => s.live.link, NO_ANSWER],
	["/fork", "fork", (s) => s.live.link, unknown("/fork")],
];
for (const [command, name, placeOf, says] of CALLS)
	test(`${command}, no answer to ${name}: the change ends, texts go again, and a late answer moves nothing`, async (t) => {
		const s = await open(t, ["ONE", "TWO", "THREE"], { plugins: [TREE] });
		for (const text of ["first", "second"]) await s.session.prompt(text);
		await until("the plugin", () => s.live.link.hasFork());
		await s.roam.make("B");
		const place = placeOf(s);
		const own = place[name];
		const late = Promise.withResolvers();
		let answered;
		place[name] = (...args) => {
			place[name] = own; // only this call
			shorten(s.live.link, 2000);
			return late.promise.then(() => (answered = own.apply(place, args)));
		};
		const done = START[command](s);
		await s.session.prompt("in the change");
		await done;
		assert.equal(s.count(says), 1, s.notices.join("\n"));
		assert.equal(s.typed(), "in the change");
		s.type("");
		await s.session.prompt("after it");
		late.resolve();
		await late.promise;
		await answered;
		await new Promise((r) => setTimeout(r, 300));
		assert.equal(s.at(), s.roam.session);
		assert.deepEqual(await s.onRoam(), ["first", "second", "after it"]);
		const made = (await s.peer.sessions()).length - 2;
		assert.equal(made, says === NO_ANSWER ? 0 : 1); // /resume shows a late session
	});

for (const command of ["/resume", "/new"])
	test(`${command}, no first view of the new session: the change ends on the old session`, async (t) => {
		let silent = false;
		const opened = (link) => {
			if (!silent) return;
			link.limit = 2000;
			link.branch(link.main()).onView = async () => {};
		};
		const s = await open(t, ["ONE"], { opened });
		await s.roam.make("B");
		silent = true;
		await START[command](s);
		const why = "it gave no answer in 2 s";
		const text = command === "/new" ? `Roam made the session "New session", but it did not open: ${why}. Go to it with /resume.` : NO_ANSWER;
		assert.equal(s.count(text), 1, s.notices.join("\n"));
		await s.session.prompt("goes on");
		assert.deepEqual([s.at(), await s.onRoam()], [s.roam.session, ["goes on"]]);
	});

test("no answer to a move in the tree: it ends, then a text goes and a command changes the session", async (t) => {
	const s = await open(t, ["ONE", "TWO", "THREE"], { plugins: [TREE] });
	for (const text of ["first", "second"]) await s.session.prompt(text);
	await until("the tree", () => s.agent.hasTree);
	const { tree, summary } = s.live.link;
	tree.move = summary.move = () => {
		shorten(s.live.link, 5000);
		return new Promise(() => {});
	};
	const moved = select(s.session, secondPrompt(s));
	const text = s.session.prompt("typed in the move");
	assert.deepEqual([await moved, s.lists], [{ cancelled: true }, []], "no question after it");
	assert.equal(s.count("Result of the move unknown: Roam gave no answer in 5 s. If the session moves late, this terminal ends."), 1);
	await text;
	assert.deepEqual(await s.onRoam(), ["first", "second", "typed in the move"]);
	await s.enter("/new");
	assert.notEqual(s.at(), s.roam.session);
});

test("a loss while /new has no answer: the command ends at once, and its notice is on the new screen", async (t) => {
	const s = await open(t, []);
	let [called, ended] = [false, false];
	s.live.link.makeSession = () => new Promise(() => (called = true));
	void s.enter("/new").then(() => (ended = true));
	await until("the call", () => called);
	s.proxy.cut();
	await until("the end", () => ended);
	await s.again();
	assert.ok(s.notices.indexOf(unknown("/new")) > s.notices.indexOf(AGAIN), s.notices.join("\n"));
});

test("the list of /resume waits for the person without a limit", async (t) => {
	const s = await open(t, []);
	const other = await s.roam.make("B");
	s.user.choose = (rows) => {
		shorten(s.live.link, 500);
		return new Promise((resolve) => setTimeout(resolve, 1000, rows[0]));
	};
	await s.enter("/resume");
	assert.equal(s.at(), other);
});

test("each page of a history has the limit", async (t) => {
	const roam = await startRoam([]);
	const proxy = await startProxy(roam.url);
	t.after(() => (proxy.close(), roam.close()));
	const link = await attach({ url: proxy.url, token: roam.token, session: roam.session, limit: 300 });
	proxy.down = false;
	await assert.rejects(link.history(), /it gave no answer in 0.3 s/);
	link.close();
});

test("the limit: longer than the longest good answer (38 s), and it ends", async (t) => {
	mock.timers.enable({ apis: ["setTimeout"] });
	t.after(() => mock.timers.reset());
	let error;
	inTime(new Promise(() => {})).catch((e) => (error = e));
	mock.timers.tick(38_000);
	await new Promise(setImmediate);
	assert.equal(error, undefined);
	mock.timers.tick(7_000);
	await new Promise(setImmediate);
	assert.equal(error.message, "it gave no answer in 45 s");
	assert.equal(await inTime("an answer"), "an answer");
});
