// The texts of the user during a change of the session (../../model/Fork.tla: OwnSession, Settled).
import assert from "node:assert/strict";
import { test } from "node:test";
import { slowTool, TREE } from "./fixture.ts";
import { CHANGES, open as openLive } from "./live.mjs";
import { fork, until } from "./terminal.mjs";

/** A terminal whose next attach waits for `free`. An error for `free` makes the attach fail. */
async function open(t, script, options) {
	let gate;
	let free = () => {};
	t.after(() => free()); // a failed test must end too
	const s = await openLive(t, script, { ...options, opened: () => gate });
	return Object.assign(s, {
		hold() {
			const { promise, resolve, reject } = Promise.withResolvers();
			promise.catch(() => {});
			gate = promise;
			free = (error) => (error ? reject(error) : resolve());
			return free;
		},
	});
}
const saidAll = async (s) => Promise.all((await s.peer.sessions()).map(({ workspace }) => s.saidIn(workspace)));

/** Each command, the prompts of the new session, and the prompt for its editor. */
const COMMANDS = {
	"/new": [(s) => s.enter("/new"), []],
	"/resume": [(s) => s.enter("/resume B"), []],
	"/clone": [(s) => fork(s), ["first", "second"]],
	"/fork": [(s) => fork(s, s.session.getUserMessagesForForking()[1].entryId), ["first"], "second"],
};
for (const [command, [start, has, prompt]] of Object.entries(COMMANDS))
	for (const works of [true, false])
		test(`${command}, ${works ? "then a new screen" : "and no new screen"}: each typed text of the change is in the editor, and Roam has none`, async (t) => {
			const s = await open(t, ["ONE", "TWO", "THREE"], { plugins: [TREE] });
			for (const text of ["first", "second"]) await s.session.prompt(text);
			await until("the plugin", () => s.live.link.hasFork());
			if (command === "/resume") await s.roam.make("B");
			const free = s.hold();
			const { link } = s.live;
			const early = s.enter("typed before"); // its Enter was in time, but it is not at Roam
			const done = start(s);
			const texts = [early, s.enter("at once"), s.session.prompt("after Alt+Enter", { streamingBehavior: "followUp" })];
			await until("the attach", () => s.live.link !== link);
			texts.push(s.enter("late"), s.session.sendUserMessage("of an extension", { deliverAs: "steer" }));
			await Promise.all(texts);
			free(works ? undefined : new Error("no attach"));
			await done;
			const all = ["typed before", "at once", "after Alt+Enter", "late"]; // the text of the extension is dropped
			assert.equal(s.typed(), [...(works && prompt ? [prompt] : []), ...all].join("\n\n"));
			assert.equal(s.at() === s.roam.session, !works);
			assert.deepEqual([s.shown(), await s.onRoam()], [works ? has : ["first", "second"], ["first", "second"]]);
			for (const said of await saidAll(s)) assert.ok(said.every((text) => ["first", "second"].includes(text)));
			assert.ok(works || s.count(CHANGES) >= 4);
			assert.equal(s.count(`A text of an extension did not go to Roam: ${CHANGES}`), 1);
			s.type("");
			await s.enter("goes on");
			assert.deepEqual(await s.saidIn(s.at()), [...(works ? has : ["first", "second"]), "goes on"]);
		});
test("a steer in a run, during /new: the run goes on without it", async (t) => {
	const s = await open(t, [slowTool]);
	void s.session.prompt("slow");
	await until("the tool", () => s.agent.state.pendingToolCalls.size > 0 && s.unsent().length === 0);
	const done = s.enter("/new");
	await Promise.all([s.enter("a steer"), s.session.steer("a steer of pi"), s.session.followUp("a follow-up")]);
	await done;
	assert.deepEqual([s.typed(), s.inbox(), s.running()], ["a steer\n\na steer of pi\n\na follow-up", 0, true]);
	assert.deepEqual(s.shown(), []);
	await s.peer.abort();
});
test("Esc in a change: it stops the run of the old session, and the change goes on", async (t) => {
	const s = await open(t, [slowTool]);
	void s.session.prompt("slow");
	await until("the tool", () => s.agent.state.pendingToolCalls.size > 0 && s.unsent().length === 0);
	const free = s.hold();
	const { link } = s.live;
	const done = s.enter("/new");
	await until("the attach", () => s.live.link !== link);
	await s.session.abort();
	await until("the stop", () => !s.running());
	free();
	await done;
	assert.deepEqual([s.at() === s.roam.session, s.shown()], [false, []]);
});
test("a text that pi gives to the next session: it comes back, and the same text of an extension goes", async (t) => {
	const s = await open(t, ["ONE", "TWO"]);
	s.editor.onSubmit = () => {}; // pi keeps an Enter while it waits for a prompt
	s.editor.onSubmit("kept by pi");
	await s.enter("/new");
	await s.session.prompt("kept by pi");
	assert.deepEqual([s.typed(), s.shown()], ["kept by pi", []]);
	await s.session.prompt("kept by pi");
	assert.deepEqual(s.shown(), ["kept by pi"]);
});
test("the notice of the texts that came back is on the new screen", async (t) => {
	const s = await open(t, ["ONE"]);
	const old = s.session;
	const screens = [];
	s.notices.push = (text) => /in the editor again/.test(text) && screens.push(s.session);
	const done = s.enter("/new");
	await s.enter("typed then");
	await done;
	assert.deepEqual([screens.length, screens.includes(old)], [1, false]);
});
test("a command in a change: refused, its words come back, and the old session keeps its name", async (t) => {
	const s = await open(t, ["ONE"]);
	const done = s.enter("/new");
	await Promise.all([s.enter("/name Other"), s.enter("/resume Demo")]);
	assert.equal(s.count(CHANGES), 2);
	await done;
	assert.equal(s.typed(), "/name Other\n\n/resume Demo");
	assert.ok((await s.peer.sessions()).some(({ name }) => name === "Demo"));
});
test("the list of /resume: no text goes; after Esc and after a loss, texts go again", async (t) => {
	const s = await open(t, ["ONE", "TWO"]);
	await s.roam.make("B");
	let answer = Promise.withResolvers();
	s.user.choose = () => answer.promise;
	const listed = s.enter("/resume");
	await until("the list", () => s.lists.length === 1);
	await s.session.prompt("behind the list");
	assert.equal(s.typed(), "behind the list");
	answer.resolve();
	await listed;
	s.type("");
	await s.session.prompt("after Esc");
	answer = Promise.withResolvers(); // pi drops this list at the loss and never answers
	void s.enter("/resume");
	await until("the list", () => s.lists.length === 2);
	s.proxy.cut();
	await s.again();
	await s.session.prompt("after a loss");
	assert.deepEqual([await s.onRoam(), s.at()], [["after Esc", "after a loss"], s.roam.session]);
});

/** A terminal with pi's loop of prompts, and an extension that holds the prompt "a" until `letGo`. */
async function openHeld(t, script) {
	const { promise, resolve: letGo } = Promise.withResolvers();
	let holds = false;
	const holder = (api) =>
		api.on("input", async ({ text }) => {
			if (text !== "a") return;
			holds = true;
			await promise;
		});
	t.after(() => letGo());
	const s = await open(t, script, { factories: [holder] });
	let loop = Promise.resolve();
	/** An Enter: pi gives a text to the session of now, after the prompt before it returned. */
	const enter = (text) => {
		s.editor.onSubmit = (own) => (loop = loop.then(() => s.session.prompt(own)));
		return s.editor.onSubmit(text);
	};
	void enter("a");
	await until("the extension", () => holds);
	return Object.assign(s, { letGo, enter, loop: () => loop });
}
test("an extension holds a prompt past the change: this text and the next one do not go to the new session", async (t) => {
	const s = await openHeld(t, ["ONE", "TWO"]);
	void s.enter("b");
	await s.enter("/new");
	assert.notEqual(s.at(), s.roam.session);
	s.letGo();
	await s.loop();
	assert.deepEqual([s.typed(), s.shown(), await s.saidIn(s.at()), await s.onRoam()], ["a\n\nb", [], [], []]);
});
test("a text typed in a change that failed, and held by pi: it stays in the editor, and the text before it goes", async (t) => {
	const s = await openHeld(t, ["ONE", "TWO"]);
	const free = s.hold();
	const { link } = s.live;
	const done = s.enter("/new");
	void s.enter("b");
	await until("the attach", () => s.live.link !== link);
	free(new Error("no attach"));
	await done;
	s.letGo();
	await s.loop();
	assert.deepEqual([s.typed(), await s.onRoam()], ["b", ["a"]]);
});
test("a prompt that an extension lets go in the change: no run starts on the screen", async (t) => {
	const s = await openHeld(t, ["ONE"]);
	const free = s.hold();
	const { link } = s.live;
	const done = s.enter("/new");
	await until("the attach", () => s.live.link !== link);
	s.letGo();
	await new Promise((r) => setTimeout(r, 200));
	assert.deepEqual([s.events.filter(({ type }) => type === "agent_start"), s.session.isStreaming], [[], false]);
	free();
	await done;
	await s.loop();
	assert.deepEqual([s.typed(), await s.onRoam()], ["a", []]);
});
const RETURNED = "2 messages are in the editor again: they did not go to Roam. Enter sends them to this session.";
for (const works of [true, false])
	test(`the texts of a change ${works ? "that ends: the new screen tells of them" : "that failed: the old screen has their notices"}`, async (t) => {
		const s = await open(t, ["ONE"], { plugins: [TREE] });
		const free = s.hold();
		const { link } = s.live;
		const done = s.enter("/new");
		await Promise.all([s.enter("x"), s.enter("y"), s.session.sendUserMessage("of an extension")]);
		await until("the attach", () => s.live.link !== link);
		free(works ? undefined : new Error("no attach"));
		await done;
		assert.equal(s.count(RETURNED), works ? 1 : 0);
		assert.ok(!works || s.notices.lastIndexOf(RETURNED) > s.notices.lastIndexOf(CHANGES));
		await s.enter("/new");
		assert.equal(s.count(RETURNED), works ? 1 : 0); // told 1 time
	});
