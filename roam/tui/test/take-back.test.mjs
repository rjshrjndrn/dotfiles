// Alt+Up (../../model/TakeBack.tla): the queued texts of the user come back to the editor.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { callAnswer } from "@earendil-works/pi-roam/v1/testing";
import { attach } from "../src/link.mjs";
import { slowTool } from "./fixture.ts";
import { TakeBack } from "../src/take-back.mjs";
import { AGAIN, open as openLive } from "./live.mjs";
import { until } from "./terminal.mjs";

const BACK = (n) => `${n} messages are in the editor again. Roam does not have them.`;
const NONE = "No message came back: Roam has none of yours in its queue.";
const UNKNOWN = (n) => `Roam gave no answer for ${n} messages. A message that Roam does not have comes back to the editor.`;
const DOUBT = "Roam did not confirm that it gave this message back. Look in the session before you send it again.";
const EXTENSION = (n) => `${n} messages of an extension stay in Roam's queue.`;
const STOPPED = (n) => `${n} withdrawn messages of an extension stay on Roam.`;
const STILL = (text) => `Roam still had this message: "${text}". It came to the editor before, so it does not come again.`;
const HAS = 'The session has the message "one" now, so Alt+Up does not bring it. If you sent it more than 1 time, count them there.';

/** A run goes on; the queue has `texts`: [text, whenBusy]. The user has "draft" in the editor. */
async function open(t, texts = [], { script = [slowTool, "TWO", "THREE"], ...options } = {}) {
	const s = await openLive(t, script, options);
	void s.session.prompt("slow");
	await until("the run", () => s.running() && s.session.isStreaming && s.unsent().length === 0);
	await until("the person", () => s.live.link.person()); // Roam tells it after the attach
	const main = () => s.live.link.branch(s.live.link.main());
	/** Texts of this person from another client: this terminal has no record of them. */
	const add = async (more) => {
		const n = s.inbox();
		for (const [text, whenBusy = "followUp"] of more) await s.peer.submit(text, whenBusy, randomUUID());
		let here;
		await main().onView((view) => (here = view.docs["pi.inbox"]?.items?.length ?? 0));
		await until("the queue, also on the link of the terminal", () => s.inbox() === n + more.length && here === s.inbox());
	};
	await add(texts);
	s.type("draft");
	const up = () => {
		s.editor.onAction("app.message.dequeue", () => assert.fail("pi's own Alt+Up"));
		return s.editor.actionHandlers.get("app.message.dequeue")();
	};
	const inQueue = () => s.queue().map(({ content }) => content[1].text);
	const count = (text) => assert.equal(s.count(text), 1, `${text}\n--\n${s.notices.join("\n")}`);
	return Object.assign(s, { main, add, up, inQueue, one: count });
}

test("2 queued texts: both are in the editor before the draft, in pi's order, and Roam has none", async (t) => {
	const s = await open(t, [["later"], ["now", "steer"], ["last"]]);
	await s.up();
	assert.equal(s.typed(), "now\n\nlater\n\nlast\n\ndraft");
	await until("the empty queue", () => s.inbox() === 0);
	assert.deepEqual([s.notices, s.unsent()], [[BACK(3)], []]);
	await s.peer.abort();
	assert.deepEqual(await s.onRoam(), ["slow"]);
});

test("a queued text that starts with !, with others and a draft: a message, never a !command", async (t) => {
	const s = await open(t, [["!echo X"], ["words for the agent"]]);
	s.type("!ls");
	await s.up();
	assert.deepEqual([s.typed(), s.notices], ["message: !echo X\n\nwords for the agent\n\n!ls", [BACK(2)]]);
});

test("nothing to take back: a notice, and the draft stays", async (t) => {
	const s = await open(t);
	await s.up();
	assert.deepEqual([s.notices, s.typed()], [[NONE], "draft"]);
});

test("the text of another person stays in the queue", async (t) => {
	const s = await open(t, [["mine"]]);
	const other = await attach({ ...s.roam, token: await s.roam.tokenOf("participant") });
	await other.submit("of another", "followUp", randomUUID());
	await until("the queue", () => s.inbox() === 2);
	await s.add([]);
	await s.up();
	await until("the queue", () => s.inbox() === 1);
	assert.deepEqual([s.typed(), s.inQueue(), s.notices], ["mine\n\ndraft", ["of another"], [BACK(1)]]);
	other.close();
});

test("the text of an extension stays in the queue, also after a loss, and after a Stop Alt+Up does not take it", async (t) => {
	let pi;
	const s = await open(t, [["mine"]], { factories: [(api) => (pi = api)] });
	pi.sendUserMessage("of a program", { deliverAs: "followUp" });
	await until("the queue", () => s.inbox() === 2);
	s.proxy.cut();
	await s.again();
	await s.up();
	assert.deepEqual([s.typed(), s.count(EXTENSION(1)), s.count(BACK(1))], ["mine\n\ndraft", 1, 1]);
	await until("the queue", () => s.inbox() === 1);
	assert.deepEqual(s.inQueue(), ["of a program"]);
	await s.peer.abort();
	await until("the end", () => !s.session.isStreaming && s.inbox() === 0);
	const holds = "Roam holds 1 withdrawn messages of an extension. Alt+Up leaves them there.";
	await until("the notice", () => s.notices.some((text) => text.startsWith("Roam holds")));
	await s.up();
	assert.deepEqual([s.typed(), s.count(EXTENSION(1)), s.count(STOPPED(1)), s.count(NONE)], ["mine\n\ndraft", 1, 1, 0]);
	assert.deepEqual(s.notices.filter((text) => text.startsWith("Roam holds")), [holds]);
});

test("a Stop with a text of the user and one of an extension: each has its own notice", async (t) => {
	let pi;
	const s = await open(t, [["mine"]], { factories: [(api) => (pi = api)] });
	pi.sendUserMessage("of a program", { deliverAs: "followUp" });
	await until("the queue", () => s.inbox() === 2);
	await s.peer.abort();
	await until("the notice", () => s.notices.some((text) => text.startsWith("Roam holds")));
	s.one("Roam holds 1 withdrawn messages. Alt+Up takes them back. Roam holds 1 withdrawn messages of an extension. Alt+Up leaves them there.");
	await s.up();
	assert.deepEqual([s.typed(), s.count(BACK(1)), s.count(STOPPED(1))], ["mine\n\ndraft", 1, 1]);
});

test("after a Stop of another client: Alt+Up takes the texts that Roam holds", async (t) => {
	const s = await open(t, [["one"], ["two"]]);
	await s.peer.abort();
	await until("the notice", () => s.notices.some((text) => text.startsWith("Roam holds 2 withdrawn messages")));
	s.one("Roam holds 2 withdrawn messages. Alt+Up takes them back.");
	await s.up();
	assert.equal(s.typed(), "one\n\ntwo\n\ndraft");
	await s.up();
	assert.deepEqual([s.typed(), s.count(NONE)], ["one\n\ntwo\n\ndraft", 1]);
});

test("a Stop between the key and the call: the text comes back from the other list", async (t) => {
	const s = await open(t, [["one"]]);
	const { withdraw } = s.main();
	s.main().withdraw = async (item) => {
		await s.peer.abort();
		return withdraw(item);
	};
	await s.up();
	assert.deepEqual([s.typed(), s.count(BACK(1))], ["one\n\ndraft", 1]);
});

test("the run or another client took the text first: it is not in the editor", async (t) => {
	const s = await open(t, [["one"], ["two"]]);
	const { withdraw } = s.main();
	const [first] = s.queue();
	s.main().withdraw = async (item) => {
		if (item === first.id) assert.equal(await s.peer.branch(s.peer.main()).withdraw(item), "withdrawn");
		return withdraw(item);
	};
	await s.up();
	assert.deepEqual([s.typed(), s.notices], ["two\n\ndraft", [BACK(1)]]);
});

test("2 terminals at one moment: each text is in 1 of them", async (t) => {
	const s = await open(t, [["one"], ["two"], ["three"], ["four"]]);
	const peer = s.peer.branch(s.peer.main());
	const [, ...theirs] = await Promise.all([s.up(), ...s.queue().map(({ id }) => peer.withdraw(id))]);
	const mine = s.typed().split("\n\n").length - 1;
	assert.equal(mine + theirs.filter((answer) => answer === "withdrawn").length, 4);
});

test("the answer is lost after Roam gave the text back: it comes with a warning, and only the second Enter sends it", async (t) => {
	const s = await open(t, [["one"]]);
	s.proxy.down = false; // the calls get to Roam, but no answer comes here
	void s.up();
	await until("Roam gave it back", () => s.inbox() === 0);
	assert.deepEqual([s.typed(), s.unsent()], ["draft", ["one"]]); // the exit prints it
	s.proxy.cut();
	await s.again();
	await until("the text", () => s.count(DOUBT) === 1);
	assert.ok(s.notices.indexOf(DOUBT) > s.notices.indexOf(AGAIN));
	assert.deepEqual([s.typed(), s.unsent()], ["one\n\ndraft", []]);
	s.type(""); // pi clears the editor at Enter
	await s.enter("one\n\ndraft");
	assert.deepEqual([s.typed(), s.inbox()], ["one\n\ndraft", 0]);
	s.type("");
	await s.enter("one\n\ndraft");
	await until("the queue", () => s.inbox() === 1);
});

test("the call is lost before Roam: the text stays in the queue, and the next Alt+Up takes it", async (t) => {
	const s = await open(t, [["one"]]);
	s.proxy.up = false;
	void s.up();
	await new Promise((r) => setTimeout(r, 100));
	s.proxy.cut();
	await s.again();
	await new Promise((r) => setTimeout(r, 300));
	assert.deepEqual([s.typed(), s.inbox(), s.count(DOUBT)], ["draft", 1, 0]);
	await s.up();
	assert.deepEqual([s.typed(), s.count(BACK(1)), s.unsent()], ["one\n\ndraft", 1, []]);
});

test("a lost call for a text that Roam holds after a Stop: it stays there", async (t) => {
	const s = await open(t, [["one"]]);
	await s.peer.abort();
	await until("the notice", () => s.notices.some((text) => text.startsWith("Roam holds 1 withdrawn")));
	s.proxy.up = false;
	void s.up();
	await new Promise((r) => setTimeout(r, 100));
	s.proxy.cut();
	await s.again();
	await new Promise((r) => setTimeout(r, 300));
	assert.deepEqual([s.typed(), s.count(DOUBT)], ["draft", 0]);
	await s.up();
	assert.equal(s.typed(), "one\n\ndraft");
});

for (const when of ["in the loss", "after it"])
	test(`a lost answer, and the run took the text ${when}: no copy comes, and a notice tells where it is`, async (t) => {
		const s = await open(t, [["one", "steer"]], { script: [callAnswer("spike_slow", { ms: 4000 }), "TWO"] });
		s.proxy.up = false;
		void s.up();
		await new Promise((r) => setTimeout(r, 100));
		s.proxy.refuse = when === "in the loss";
		s.proxy.cut();
		if (when === "after it") {
			await s.again();
			assert.equal(s.inbox(), 1);
		}
		await until("the end", async () => (await s.onRoam()).includes("one") && !s.running());
		s.proxy.refuse = false;
		await s.again();
		await until("the notice", () => s.count(HAS) === 1).catch(() => assert.fail(s.notices.join("\n")));
		assert.deepEqual([s.typed(), s.unsent(), s.count(DOUBT)], ["draft", [], 0]);
	});

test("a call that Roam never answers ends after the limit; the text comes when Roam does not have it", async (t) => {
	const s = await open(t, [["one"], ["two"]]);
	const { withdraw } = s.main();
	const [first] = s.queue();
	s.main().withdraw = (item) => {
		s.live.link.limit = item === first.id ? 1000 : undefined; // a good call can take longer
		return item === first.id ? new Promise(() => {}) : withdraw(item);
	};
	await s.up();
	assert.deepEqual([s.typed(), s.unsent(), s.count(UNKNOWN(1)), s.count(BACK(1))], ["two\n\ndraft", ["one"], 1, 1]);
	assert.deepEqual(s.inQueue(), ["one"]);
	await withdraw(first.id); // Roam does the call late
	await until("the text", () => s.count(DOUBT) === 1);
	assert.deepEqual([s.typed(), s.unsent()], ["one\n\ntwo\n\ndraft", []]);
});

test('the second Alt+Up after a call without an answer: "gone" is no proof that the agent has the text', async (t) => {
	const s = await open(t, [["one"]]);
	const { withdraw } = s.main();
	s.main().withdraw = () => ((s.live.link.limit = 500), new Promise(() => {}));
	await s.up();
	s.one(UNKNOWN(1));
	s.main().withdraw = async (item) => {
		s.live.link.limit = undefined;
		await withdraw(item); // the late call
		return "gone";
	};
	await s.up();
	await until("the text", () => s.count(DOUBT) === 1);
	assert.deepEqual([s.typed(), s.unsent()], ["one\n\ndraft", []]);
});

/** 1 text "one" with the id 5 on the branch "1", after an Alt+Up where `branch` did not answer. `older`: the entries at the last attach. */
async function inDoubt(older, branch = { withdraw: () => new Promise(() => {}) }) {
	const content = ['<sender kind="person" person="p" name="P"/>', "one"].map((text) => ({ type: "text", text }));
	const data = (person) => ({ author: { kind: "person", person, name: "P" } });
	const entry = (id, person = "p") => ({ id, kind: "pi.harness.input", data: data(person), model: [{ role: "user", content }] });
	const waiting = { id: 5, mode: "followUp", content, entry: { kind: "pi.harness.input", data: data("p") } };
	const [backs, tells, ended] = [[], [], []];
	const giveBack = (list) => backs.push(...list.map(({ text }) => text));
	const copies = new TakeBack({ giveBack, tell: (text) => tells.push(text), history: () => older(entry), sure: ({ item }) => ended.push(item) });
	const inTime = (work) => Promise.race([work, new Promise((_, reject) => setTimeout(reject, 50, new Error("no answer")))]);
	const view = { entries: [], docs: { "pi.inbox": { items: [waiting] } } };
	await copies.press({ person: "p", key: "1", branch, inTime, view, returned: [] });
	assert.deepEqual([backs, tells, copies.texts()], [[], [UNKNOWN(1)], ["one"]]);
	const look = (key, ids = [], { branch, returned = [] } = {}) =>
		copies.look({ person: "p", key, branch, inTime, view: { entries: ids.map((id) => entry(id)), docs: {} }, returned });
	/** The text came to the editor with the warning, then a Stop puts it in the other list: `take` is the answer to the call. */
	const listed = (take, key = "1") => look(key, [], { branch: { take }, returned: [{ item: 5, said: "one", mentions: [] }] });
	return { backs, tells: () => tells.slice(1), copies, look, listed, ended };
}
test("a copy in doubt: a view of another branch tells nothing of it", async () => {
	const { backs, copies, look } = await inDoubt(() => []);
	look("2");
	assert.deepEqual([backs, copies.size], [[], 1]);
	look("1");
	assert.deepEqual([backs, copies.size], [["one"], 0]);
});
test("a copy in doubt: an older entry with the same text, or one of another person, is not the text", async () => {
	const { backs, tells, look } = await inDoubt((entry) => [entry(3), entry(7, "another")]);
	look("1", [4]);
	assert.deepEqual([backs, tells()], [["one"], []]);
});
test("a copy in doubt: the agent took the text before the last attach", async () => {
	const { backs, tells, look } = await inDoubt((entry) => [entry(7)]);
	look("1");
	assert.deepEqual([backs, tells()], [[], [HAS]]);
});
test("the second call for a text has a limit too", async () => {
	const { copies } = await inDoubt(() => [], { withdraw: async () => "gone", take: () => new Promise(() => {}) });
	assert.equal(copies.size, 1);
});

test("a warned text that Roam lists later: the program takes it by its id, and it does not come again", async () => {
	const { backs, tells, copies, look, listed, ended } = await inDoubt(() => []);
	look("1");
	const calls = [];
	const take = async (item) => calls.push(item) > 0;
	await listed(take, "2"); // another branch or session has its own ids
	assert.deepEqual([calls, tells()], [[], []]);
	await Promise.all([listed(take), listed(take)]);
	await listed(take);
	assert.deepEqual([calls, backs, tells(), ended, copies.size], [[5], ["one"], [STILL("one")], [5], 0]);
});
test("a warned text that Roam lists later, and the call has no answer or a refusal: the next view asks again, and the text is told 1 time", async () => {
	const { backs, tells, look, listed, ended } = await inDoubt(() => []);
	look("1");
	await listed(() => new Promise(() => {}));
	await listed(() => Promise.reject(new Error("the link closed")));
	assert.deepEqual([tells(), ended], [[STILL("one")], []]);
	await listed(async () => true);
	assert.deepEqual([backs, tells(), ended], [["one"], [STILL("one")], [5]]);
});
test("a warned text that another client took from Roam's list: the warning stays", async () => {
	const { backs, look, listed, ended } = await inDoubt(() => []);
	look("1");
	await listed(async () => false);
	assert.deepEqual([backs, ended], [["one"], []]);
});

for (const late of ["onReturned", "onView"])
	test(`Alt+Up on a frozen link, a new attach, then Esc, and ${late} is late: the text comes 1 time, and the agent gets it 1 time`, async (t) => {
		let news = 0;
		const opened = (link) => {
			news = 0;
			const { branch } = link;
			link.branch = (key) => {
				const own = branch(key);
				if (own.tested) return own;
				const listen = own[late];
				return Object.assign(own, { tested: true, [late]: (on) => listen((list) => setTimeout(() => (news++, on(list)), 300)) });
			};
		};
		const s = await open(t, [["one"]], { opened });
		s.proxy.up = false; // the call never gets to Roam
		void s.up();
		await new Promise((r) => setTimeout(r, 100));
		s.proxy.cut();
		await s.again();
		await until("the run on the new screen", () => s.session.isStreaming);
		await until("the end of the call", () => s.count(UNKNOWN(1)) === 1);
		await until("the first list", () => news > 0);
		const { take } = s.main();
		let taken;
		s.main().take = (item) => (taken = take(item));
		await s.session.abort();
		const HOLDS = "Roam holds 1 withdrawn messages. Alt+Up takes them back.";
		const isWarned = late === "onReturned"; // for a moment, no list of Roam has the text
		await until("the late news", () => s.count(isWarned ? STILL("one") : HOLDS) === 1);
		if (isWarned) assert.deepEqual([s.typed(), await taken], ["one\n\ndraft", true]);
		let left;
		await s.peer.branch(s.peer.main()).onReturned((items) => (left = items.length));
		if (isWarned) await until("no text on Roam", () => left === 0);
		await s.up();
		await until("no text on Roam", () => left === 0);
		assert.deepEqual([s.typed(), s.count(DOUBT), s.count(HOLDS)], ["one\n\ndraft", isWarned ? 1 : 0, isWarned ? 0 : 1]);
		s.type("");
		await s.enter("one\n\ndraft"); // no doubt any more: the first Enter sends it
		assert.deepEqual([await s.onRoam(), s.typed()], [["slow", "one\n\ndraft"], ""], s.notices.join("\n"));
	});

test("the doubt of a text that he sent already does not end the warning of the next one", async (t) => {
	const lists = [];
	const opened = (link) => {
		const { branch } = link;
		link.branch = (key) => {
			const own = branch(key);
			if (own.tested) return own;
			const { onReturned } = own;
			return Object.assign(own, { tested: true, onReturned: (on) => (lists.push(on), onReturned(on)) });
		};
	};
	const s = await open(t, [["one"], ["two"]], { opened });
	const [{ id }, { id: second }] = s.queue();
	const other = s.peer.branch(s.peer.main());
	s.main().withdraw = () => Promise.reject(new Error("the link closed"));
	await s.up();
	assert.equal(await other.withdraw(id), "withdrawn");
	await until("one", () => s.typed() === "one\n\ndraft");
	for (const _ of [1, 2]) {
		assert.equal(s.typed(), "one\n\ndraft"); // pi draws the editor between 2 Enters
		s.type("");
		await s.enter("one\n\ndraft");
	}
	assert.equal(s.typed(), "");
	assert.equal(await other.withdraw(second), "withdrawn");
	await until("two", () => s.typed() === "two");
	s.main().take = async (item) => item === id;
	lists[0]([{ item: id, said: "one", mentions: [] }]);
	await until("the late list", () => s.count(STILL("one")) === 1);
	s.type("");
	await s.enter("two");
	assert.equal(s.typed(), "two");
	assert.ok(s.notices.at(-1).startsWith("Not sent: Roam did not confirm 1 messages in this text."));
});

test("1 answer comes and 1 is lost with the connection: the new screen tells both", async (t) => {
	const s = await open(t, [["one"], ["two"]]);
	const { withdraw } = s.main();
	const [first] = s.queue();
	let answer;
	s.main().withdraw = (item) => (item === first.id ? (answer = withdraw(item)) : new Promise(() => {}));
	const taking = s.up();
	await until("the call", () => answer);
	assert.equal(await answer, "withdrawn");
	s.proxy.cut();
	await taking;
	await s.again();
	await until("the notices", () => s.count(BACK(1)) === 1 && s.count(UNKNOWN(1)) === 1);
	assert.ok(s.notices.indexOf(BACK(1)) > s.notices.indexOf(AGAIN));
	assert.equal(s.typed(), "one\n\ndraft");
});

test("a warned text, then /new: a text of the new session with the same id is another text", async (t) => {
	const s = await open(t, [["one"], ["two"], ["three"], ["four"]], { script: [slowTool, slowTool] });
	const ids = s.queue().map(({ id }) => id);
	const key = s.live.link.main();
	s.main().withdraw = () => Promise.reject(new Error("the link closed"));
	await s.up();
	for (const id of ids) assert.equal(await s.peer.branch(s.peer.main()).withdraw(id), "withdrawn");
	await until("the texts", () => ["one", "two", "three", "four"].every((text) => s.typed().includes(text)));
	s.type("");
	await until("the end of the doubt", () => s.editor.render(80) && s.editor.getText() === "");
	await new Promise(setImmediate);
	await s.enter("/new");
	void s.session.prompt("slow");
	await until("the run", () => s.session.isStreaming && s.unsent().length === 0);
	const branch = s.main();
	const texts = ["five", "six", "seven"];
	for (const text of texts) await branch.submit(text, "followUp", randomUUID());
	let items = [];
	await branch.onView((view) => (items = (view.docs["pi.inbox"]?.items ?? []).map(({ id }) => id)));
	await until("the queue", () => items.length === 3);
	assert.ok(items.some((id) => ids.includes(id)) && s.live.link.main() === key, `${items}, and before ${ids}`);
	await s.session.abort();
	await until("the list", () => s.notices.at(-1).startsWith("Roam holds 3 withdrawn messages"));
	await s.up();
	assert.equal(s.typed(), texts.join("\n\n"));
	assert.deepEqual(s.notices.filter((text) => text.startsWith("Roam still had")), []);
});
test("Alt+Up just after the attach, then /new: no text comes in the change", async (t) => {
	const s = await open(t, [["one"]]);
	const { link } = s.live;
	const { person, makeSession } = link;
	let calls = 0;
	let isKnown = false;
	s.main().withdraw = async () => (calls++, "gone");
	link.person = () => (isKnown ? person() : undefined);
	const { promise, resolve: free } = Promise.withResolvers();
	link.makeSession = async (...input) => (await promise, makeSession(...input));
	const taking = s.up();
	const change = s.enter("/new");
	isKnown = true;
	await taking;
	assert.deepEqual([calls, s.typed()], [0, "draft"]);
	free();
	await change;
});

test("a refusal of Roam is an answer: the text stays there, and no copy stays here", async (t) => {
	const s = await open(t, [["one"]]);
	s.main().withdraw = () => Promise.reject(Object.assign(new Error("this session's work ended"), { code: "forbidden" }));
	await s.up();
	assert.deepEqual([s.typed(), s.unsent(), s.inbox()], ["draft", [], 1]);
	s.one("Roam did not take back messages: this session's work ended");
});

test("Alt+Up 2 times at one moment: 1 call for each text", async (t) => {
	const s = await open(t, [["one"]]);
	const { withdraw } = s.main();
	let calls = 0;
	s.main().withdraw = (item) => (calls++, withdraw(item));
	await Promise.all([s.up(), s.up()]);
	assert.deepEqual([calls, s.typed(), s.notices], [1, "one\n\ndraft", [BACK(1)]]);
});

test("a copy waits for Roam: no change of the session; in a change and without a connection: no Alt+Up", async (t) => {
	const s = await open(t, [["one"]]);
	const { withdraw } = s.main();
	const { promise, resolve: free } = Promise.withResolvers();
	s.main().withdraw = async (item) => {
		await promise;
		return withdraw(item);
	};
	const taking = s.up();
	await until("the copy", () => s.unsent().length === 1);
	const at = s.at();
	await s.enter("/new");
	s.one("Roam did not answer Alt+Up for 1 messages. Wait, or press it again.");
	assert.equal(s.at(), at);
	free();
	await taking;
	assert.equal(s.typed(), "one\n\ndraft");
	const change = s.enter("/new");
	await s.up();
	s.one("The session changes now.");
	await change;
	s.proxy.refuse = true;
	s.proxy.cut();
	await s.lost();
	await s.up();
	assert.equal(s.notices.at(-1), "No connection to Roam.");
	s.proxy.refuse = false;
	await s.again();
});

test("a text comes back with its image and its file; the same label of another image gets a number", async (t) => {
	const s = await open(t, [], { signedIn: true, files: { "a.md": "A" } });
	const { machine, folder } = await s.live.link.folder();
	const file = { kind: "mention", type: "pi.files.file", subject: { machine, path: `${folder}/a.md` }, label: "a.md" };
	const image = await s.live.link.newFile("image.png");
	await image.put(Buffer.from("no image"));
	const other = await s.live.link.newFile("image.png");
	await other.put(Buffer.from("another one"));
	await s.add([[["see ", file, " and ", image.mention("image 1")]], [["so ", other.mention("image 1"), " and ", file]]]);
	const subjects = s.queue().map(({ entry }) => entry.data.mentions.map(({ subject }) => subject));
	await s.up();
	assert.equal(s.typed(), "see @a.md and @image 1\n\nso @image 1 (2) and @a.md\n\ndraft");
	const text = s.typed();
	s.type("");
	await s.enter(text);
	await until("the queue", () => s.queue()[0]?.content[1].text === text);
	const [see, [so]] = subjects; // a name that comes again is words
	assert.deepEqual(s.queue()[0].entry.data.mentions.map(({ subject }) => subject), [...see, so]);
});
