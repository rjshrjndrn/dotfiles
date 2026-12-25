// /resume and /new on the real server, with a second client that reads what Roam has.
import assert from "node:assert/strict";
import diagnostics from "node:diagnostics_channel";
import { test } from "node:test";
import { noFolder } from "./chat.mjs";
import { slowTool } from "./fixture.ts";
import { AGAIN, CHANGES, open } from "./live.mjs";
import { until } from "./terminal.mjs";

const words = (label) => label.replace(/ · .*/, "");
const ids = async ({ peer }) => (await peer.sessions()).map(({ workspace }) => workspace);

test("/resume: the list has the other sessions, also of a project. A select goes to that session, and the first one stays", async (t) => {
	const s = await open(t, ["ONE", "TWO"]);
	await s.session.prompt("in A");
	const project = await s.roam.make("Proj", { kind: "pi.coding.project", input: { folder: s.roam.dataDir } });
	const inProject = await s.roam.make("in a project", { place: project });
	const b = await s.roam.make("B");
	const a = await s.roam.make("empty");
	await s.enter("/resume"); // Esc
	assert.deepEqual([s.lists[0].title, s.lists[0].options.map(words)], ["Select the session", ["empty", "B", "in a project"]]);
	assert.equal(s.live.link.session, s.roam.session);
	s.user.choose = (rows) => rows[1];
	await s.enter("/resume");
	assert.deepEqual([s.shown(), s.live.link.session, s.at(), s.sessionManager.getSessionName()], [[], b, b, "B"]);
	await s.session.prompt("x");
	assert.deepEqual([await s.saidIn(b), await s.saidIn(s.roam.session), await s.saidIn(a)], [["x"], ["in A"], []]);
	await s.enter("/resume project");
	assert.equal(s.at(), inProject);
	await s.enter("/resume Demo");
	assert.deepEqual([s.shown(), s.at(), s.lists.length, s.notices], [["in A"], s.roam.session, 2, [CHANGES, CHANGES, CHANGES]]);
	await s.enter("/resume nothing of this");
	assert.deepEqual([s.at(), s.notices.at(-1)], [s.roam.session, 'No session has "nothing of this".']);
});
test("/resume with no other session: a notice", async (t) => {
	const s = await open(t, ["ONE"]);
	await s.enter("/resume");
	assert.deepEqual([s.lists, s.notices], [[], ["There is no other session."]]);
});
test("/resume in a run: the run goes on, the new screen is idle, and the way back shows the run", async (t) => {
	const s = await open(t, [slowTool]);
	await s.roam.make("B");
	void s.session.prompt("slow");
	await until("the run", () => s.running() && s.session.isStreaming && s.unsent().length === 0);
	await s.enter("/resume B");
	assert.deepEqual([s.session.isStreaming, s.running(), s.shown()], [false, true, []]);
	await new Promise((r) => setTimeout(r, 200));
	assert.deepEqual([s.session.isStreaming, s.running(), s.notices], [false, true, [CHANGES]]);
	await s.enter("/resume Demo");
	await until("the run is shown again", () => s.session.isStreaming);
	assert.deepEqual(s.shown(), ["slow"]);
	await s.session.abort();
	await until("the end", () => !s.running());
});
test("/new: a session beside this one, with its model and folder. 2 fast ones make 1 session", async (t) => {
	const s = await open(t, ["ONE", "TWO"]);
	await until("the models", () => s.peer.models().length > 0);
	await s.peer.setModel({ provider: s.peer.models()[0].provider, model: "faux-thinking", thinking: "high" });
	await until("the model", () => s.agent.state.model.id === "faux-thinking");
	await s.session.prompt("in A");
	await Promise.all([s.enter("/new"), s.enter("/new")]);
	const made = s.at();
	assert.deepEqual([(await ids(s)).sort(), s.shown()], [[s.roam.session, made], []]);
	await until("the model", () => s.agent.state.model.id === "faux-thinking" && s.agent.state.thinkingLevel === "high");
	assert.deepEqual(await s.live.link.folder(), await s.peer.folder());
	await s.session.prompt("y");
	assert.deepEqual([await s.saidIn(made), await s.saidIn(s.roam.session)], [["y"], ["in A"]]);
	assert.equal(s.session.messages.at(-1).content[0].text, "ONE");
	await until("Roam names it", () => s.sessionManager.getSessionName() === "y");
	assert.deepEqual(s.notices, [CHANGES, CHANGES]);
});
test("/new in a session without a folder: a new empty folder, and a notice", async (t) => {
	const s = await open(t, ["ONE"]);
	await noFolder(s.roam);
	await until("no folder", async () => (await s.live.link.folder()) === null);
	await s.enter("/new");
	assert.match((await s.live.link.folder()).folder, new RegExp(`${s.at()}$`));
	assert.deepEqual(s.notices, [CHANGES, "The old session has no folder. This one works in a new empty folder."]);
});
test("/new in a session without a model: refused, and Roam has no new session", async (t) => {
	const s = await open(t, ["ONE"]);
	await s.peer.setModel(null);
	await until("no model", () => s.agent.state.model.id === "no-model");
	await s.enter("/new");
	assert.deepEqual([s.notices, await ids(s)], [["This session has no model. Use /model, then /new."], [s.roam.session]]);
});
for (const role of ["viewer", "participant"])
	test(`a ${role}: /new is refused, and /resume works`, async (t) => {
		const s = await open(t, ["ONE"], { role });
		const b = await s.roam.make("B");
		await s.enter("/new");
		assert.deepEqual([s.notices, (await ids(s)).length], [["You have no right to make a session here."], 2]);
		await s.enter("/resume B");
		assert.equal(s.at(), b);
	});
test("a text that Roam did not confirm: /resume and /new are refused, before and after a loss. The text stays", async (t) => {
	const s = await open(t, ["ONE", "TWO"]);
	await s.roam.make("B");
	const refused = async (n) => {
		for (const command of ["/resume", "/resume B", "/new"]) await s.enter(command);
		assert.equal(s.count("Roam did not confirm 1 messages. Send or delete them first."), n);
		assert.deepEqual([s.lists, s.at(), (await ids(s)).length], [[], s.roam.session, 2]);
	};
	s.proxy.up = false;
	void s.session.prompt("not confirmed");
	await until("the send", () => s.unsent().length === 1);
	await refused(3);
	s.proxy.cut();
	await s.again();
	assert.equal(s.typed(), "not confirmed");
	await refused(6);
	assert.equal(s.typed(), "not confirmed");
	s.type(""); // the user deletes it
	s.typed();
	await new Promise(setImmediate);
	await s.enter("/resume B");
	assert.notEqual(s.at(), s.roam.session);
});
for (const [what, cut] of [
	["the old link", (s) => s.old.close()],
	["the new link", (s) => s.live.link.close()],
	["both links", (s) => s.proxy.cut()],
])
	test(`a cut of ${what} in the change: the screen and the link have 1 session, and the draft stays`, async (t) => {
		let s;
		let trick = () => {};
		s = await open(t, ["ONE", "TWO"], { opened: () => trick() });
		const b = await s.roam.make("B");
		await s.session.prompt("in A");
		s.old = s.live.link;
		trick = () => {
			trick = () => {};
			s.type("my draft");
			cut(s);
		};
		await s.enter("/resume B");
		await until("a link", () => s.agent.connected);
		if (what === "both links") await until("the new attach", () => s.count(AGAIN) === 1);
		const at = s.at();
		assert.equal(at, what === "the old link" ? b : s.roam.session);
		assert.deepEqual([s.typed(), s.shown()], ["my draft", at === b ? [] : ["in A"]]);
		await s.session.prompt("after");
		assert.deepEqual([await s.saidIn(at), s.shown()], at === b ? [["after"], ["after"]] : [["in A", "after"], ["in A", "after"]]);
	});
test("leak: each connection of 2 changes goes to Roam, 1 stays open, and no model is asked", async (t) => {
	const s = await open(t, ["ONE", "TWO"]);
	const places = new Set();
	const watch = ({ socket }) => {
		socket.on("connectionAttempt", (address, port) => places.add(`${address}:${port}`));
		socket.on("lookup", (_error, _address, _family, host) => places.add(host));
	};
	diagnostics.subscribe("net.client.socket", watch);
	t.after(() => diagnostics.unsubscribe("net.client.socket", watch));
	const first = s.live.link;
	await s.enter("/new");
	const second = s.live.link;
	await s.session.prompt("in the new one");
	await s.enter("/resume Demo");
	await s.session.prompt("in the old one");
	assert.deepEqual([first, second, s.live.link].map((link) => link.isOpen()), [false, false, true]);
	const roam = [s.roam.url, s.proxy.url].map((url) => new URL(url).host);
	assert.deepEqual([...places].sort(), roam.sort());
	assert.deepEqual([s.blockedCalls(), s.notices], [0, [CHANGES, CHANGES]]);
});
