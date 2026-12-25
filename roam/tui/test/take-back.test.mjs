// Alt+Up (../../model/TakeBack.tla): the queued texts of the user come back to the editor.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { callAnswer } from "@earendil-works/pi-roam/v1/testing";
import { attach } from "../src/link.mjs";
import { slowTool } from "./fixture.ts";
import { AGAIN, open as openLive } from "./live.mjs";
import { until } from "./terminal.mjs";

const BACK = (n) => `${n} messages are in the editor again. Roam does not have them.`;
const NONE = "No message came back: Roam has none of yours in its queue.";
const UNKNOWN = (n) => `Roam gave no answer for ${n} messages. A message that Roam does not have comes back to the editor.`;
const DOUBT = "Roam did not confirm that it gave this message back. Look in the session before you send it again.";
const EXTENSION = (n) => `${n} messages of an extension stay in Roam's queue.`;

/** A run goes on; the queue has `texts`: [text, whenBusy]. The user has "draft" in the editor. */
async function open(t, texts = [], { script = [slowTool, "TWO", "THREE"], ...options } = {}) {
	const s = await openLive(t, script, options);
	void s.session.prompt("slow");
	await until("the run", () => s.running() && s.session.isStreaming && s.unsent().length === 0);
	const main = () => s.live.link.branch(s.live.link.main());
	/** Texts of this person from another client: this terminal has no record of them. */
	const add = async (more) => {
		const n = s.inbox();
		for (const [text, whenBusy = "followUp"] of more) await s.peer.submit(text, whenBusy, randomUUID());
		await until("the queue", () => s.inbox() === n + more.length);
		await new Promise((r) => setTimeout(r, 100)); // the terminal has the view too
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
	await s.up();
	assert.deepEqual([s.typed(), s.count(EXTENSION(1)), s.count(NONE)], ["mine\n\ndraft", 2, 0]);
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
		await until("the notice", () => s.count('Alt+Up came too late: the agent has "one".') === 1).catch(() => assert.fail(s.notices.join("\n")));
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
	await s.add([[["see ", file, " and ", image.mention("image 1")]], [["so ", other.mention("image 1")]]]);
	const subjects = s.queue().map(({ entry }) => entry.data.mentions.map(({ subject }) => subject));
	await s.up();
	assert.equal(s.typed(), "see @a.md and @image 1\n\nso @image 1 (2)\n\ndraft");
	const text = s.typed();
	s.type("");
	await s.enter(text);
	await until("the queue", () => s.queue()[0]?.content[1].text === text);
	assert.deepEqual(s.queue()[0].entry.data.mentions.map(({ subject }) => subject), subjects.flat());
});
