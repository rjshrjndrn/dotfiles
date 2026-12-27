// What the screen reads from Roam at an attach, and what it keeps from before a loss. The link is a stand-in.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BARE, openTerminal, said, until } from "./terminal.mjs";

const user = (id, content = `u${id}`) => ({ id, kind: "pi.user", model: [{ role: "user", content, timestamp: id }] });
const queued = (text) => ({
	content: [{ type: "text", text: '<sender kind="person" person="p1" name="Ann"/>' }, { type: "text", text }],
	entry: { kind: "pi.harness.input", data: { author: { kind: "person", person: "p1", name: "Ann" } } },
});
const view = (entries, { live = {}, inbox = [], before } = {}) => ({
	...{ entries, before, docs: { "pi.live": live, "pi.inbox": { items: inbox } } },
});
const shown = (terminal) => said(terminal.runtime.session.messages);

/** A link to a session with these views, by branch. `cut` ends it. */
function fakeLink({ main = "1", views, list = [], returned = {}, ...members }) {
	const closed = Promise.withResolvers();
	const link = {
		...BARE,
		...{ open: true, sent: [], see: {}, reads: [], isOpen: () => link.open, closed: closed.promise },
		...{ main: () => main, onMain: (on) => (link.changed = on) },
		setMain(key) {
			main = key;
			link.changed();
		},
		close: () => link.cut(),
		cut() {
			link.open = false;
			closed.resolve();
		},
		branch: (key) => ({
			...BARE,
			onView: async (on) => {
				link.see[key] = on;
				on(views[key]);
			},
			onReturned: async (on) => on(returned[key] ?? []),
			history: async (from, to) => {
				link.reads.push([from, to]);
				return Array.from({ length: to - (from ?? 1) + 1 }, (_, i) => user(i + (from ?? 1)));
			},
			newest: async () => 0,
			submit: async (parts) => void link.sent.push(parts.join("")),
			abort: async () => {},
		}),
		tree: { onBranches: (on) => list.length > 0 && on(list), mayMove: () => true },
		...members,
	};
	return link;
}

test("an attach: history and queue are from 1 view, and a notice shows the queued texts, clean", async () => {
	const inbox = [queued("one\x1b[2J"), queued("two")];
	const link = fakeLink({ views: { 1: view([user(4), user(5)], { before: 3, inbox, live: { run: { taskId: 1 } } }) } });
	const t = await openTerminal(link);
	assert.deepEqual(shown(t), ["u1", "u2", "u3", "u4", "u5"]);
	assert.deepEqual(link.reads, [[undefined, 3]]);
	assert.deepEqual(t.notices, ['Roam has 2 messages in its queue: "one", "two". Do not send them again.']);
	await until("the run", () => t.session.isStreaming);
	await t.close();
});
test("the queue notice: each text is on 1 line, with 80 characters at most, and no character is cut in 2", async () => {
	const family = "👨‍👩‍👧";
	const inbox = [queued(" two\n\n\tlines "), queued("x".repeat(80)), queued(family.repeat(3000))];
	const t = await openTerminal(fakeLink({ views: { 1: view([user(1)], { inbox }) } }));
	const [notice] = t.notices;
	const texts = [...notice.matchAll(/"([^"]*)"/g)].map((m) => m[1]);
	assert.deepEqual(texts, ["two lines", "x".repeat(80), `${family.repeat(79)}…`]);
	await t.close();
});
test("an attach: an entry of a plugin with the kind of Roam's input, but without its data, does not stop the screen", async () => {
	const t = await openTerminal(fakeLink({ views: { 1: view([user(1), { ...user(2), kind: "pi.harness.input" }]) } }));
	assert.deepEqual(shown(t), ["u1", "u2"]);
	await t.close();
});
test("an attach to an empty queue gives no notice, and a short session needs no 2nd read", async () => {
	const link = fakeLink({ views: { 1: view([user(1)]) } });
	const t = await openTerminal(link);
	assert.deepEqual([shown(t), link.reads, t.notices], [["u1"], [], []]);
	await t.close();
});
test("a loss in the first read is an error, not a wait for all time", async () => {
	const link = fakeLink({ views: { 1: view([user(9)], { before: 8 }) } });
	const history = () => {
		link.cut();
		return new Promise(() => {});
	};
	const { branch } = link;
	link.branch = (key) => ({ ...branch(key), history });
	await assert.rejects(openTerminal(link), /The connection to Roam is lost/);
});

const LOST = "The connection to Roam is lost. Trying again.";
const NO_LINK = "No connection to Roam.";
const AGAIN = "Connected again.";
const unconfirmed = (n) =>
	`Roam did not confirm ${n} messages. They can still come. Look in the session before you send them again.`;
const notSent = (n) =>
	`Not sent: Roam did not confirm ${n} messages in this text. Look in the session, then press Enter again to send it.`;
const pause = (ms = 30) => new Promise((r) => setTimeout(r, ms));
/** Enter: the editor is empty before pi gets its text. */
function enter(t, options) {
	const text = t.typed();
	t.type("");
	return t.session.prompt(text, options);
}
/** The loss of `link` and the new screen on `next`, as connection.mjs does them. */
async function reattach(t, link, next) {
	link.cut();
	t.lose();
	await t.show(await t.read(next));
	await pause();
}

test("Enter without a connection: refused, the text stays before the draft, and Roam gets nothing", async () => {
	const link = fakeLink({ views: { 1: view([user(1)]) } });
	const t = await openTerminal(link);
	link.cut();
	await t.session.prompt("before the notice");
	t.lose();
	assert.deepEqual(t.notices, [NO_LINK, LOST]);
	t.type("draft");
	await t.session.prompt("in the wait");
	await t.session.prompt("queued", { streamingBehavior: "followUp" });
	assert.equal(t.typed(), "before the notice\n\nin the wait\n\nqueued\n\ndraft");
	assert.deepEqual([link.sent, t.unsent(), t.notices.slice(2)], [[], [], [NO_LINK, NO_LINK]]);
	assert.deepEqual(await t.session.navigateTree("x"), { cancelled: true });
	assert.equal(t.notices.at(-1), NO_LINK);
	await t.close();
});
test("Esc without a connection: a notice, and pi's own Esc", async () => {
	const link = fakeLink({ views: { 1: view([user(1)]) } });
	const t = await openTerminal(link);
	assert.equal(t.editor.onEscape, undefined); // else pi does not give its handler
	let pressed = 0;
	t.editor.onEscape = () => pressed++;
	t.editor.onEscape();
	assert.deepEqual([t.notices, pressed], [[], 1]);
	link.cut();
	t.lose();
	t.editor.onEscape();
	assert.deepEqual([t.notices, pressed], [[LOST, NO_LINK], 2]);
	await t.close();
});
test("a text without an answer: it goes to the editor of the new screen, never to Roam, and the next Enter works", async () => {
	const link = fakeLink({ views: { 1: view([user(1)]) } });
	const { branch } = link;
	const late = Promise.withResolvers();
	link.branch = (key) => ({ ...branch(key), submit: () => late.promise });
	const t = await openTerminal(link);
	const wait = t.session.prompt("one");
	await until("the run", () => t.session.isStreaming);
	await t.session.prompt("two");
	t.type("draft");
	link.cut();
	t.lose();
	await wait;
	assert.deepEqual([t.unsent(), t.session.isStreaming], [["one", "two"], false]);
	const next = fakeLink({ views: { 1: view([user(1), user(2)]) } });
	await t.show(await t.read(next));
	assert.deepEqual(shown(t), ["u1", "u2"]);
	assert.deepEqual(t.notices, [LOST, AGAIN, unconfirmed(2)]);
	assert.equal(t.typed(), "one\n\ntwo\n\ndraft");
	late.resolve();
	await pause();
	assert.deepEqual([t.typed(), t.unsent(), next.sent], ["one\n\ntwo\n\ndraft", [], []]);
	await enter(t);
	assert.deepEqual([t.typed(), next.sent, t.notices.at(-1)], ["one\n\ntwo\n\ndraft", [], notSent(2)]);
	t.type("one");
	void enter(t);
	await until("the send", () => next.sent.length > 0);
	assert.deepEqual(next.sent, ["one"]);
	await t.close();
});
/** A terminal with "one" in its editor again: Roam did not confirm it. `next`: its new link. */
async function unconfirmedText(views = { 1: view([user(1)]) }) {
	const link = fakeLink({ views: { 1: view([user(1)]) } });
	const { branch } = link;
	link.branch = (key) => ({ ...branch(key), submit: () => new Promise(() => {}) });
	const t = await openTerminal(link);
	void t.session.prompt("one");
	await until("the run", () => t.session.isStreaming);
	const next = fakeLink({ views });
	await reattach(t, link, next);
	return { t, next };
}
test("an unconfirmed text: the first Enter for a draft that is typed at that moment sends nothing", async () => {
	const { t, next } = await unconfirmedText();
	await t.session.prompt("draft"); // the screen did not draw the text yet
	assert.deepEqual([next.sent, t.typed(), t.notices.at(-1)], [[], "one\n\ndraft", notSent(1)]);
	void enter(t);
	await until("the send", () => next.sent.length > 0);
	assert.deepEqual(next.sent, ["one\n\ndraft"]);
	await t.close();
});
test("an unconfirmed text: the first Alt+Enter in a run sends nothing", async () => {
	const { t, next } = await unconfirmedText({ 1: view([user(1)], { live: { run: { taskId: 5 } } }) });
	await until("the run", () => t.session.isStreaming);
	assert.equal(t.typed(), "one");
	await enter(t, { streamingBehavior: "followUp" });
	assert.deepEqual([next.sent, t.typed(), t.notices.at(-1)], [[], "one", notSent(1)]);
	await enter(t, { streamingBehavior: "followUp" });
	assert.deepEqual(next.sent, ["one"]);
	await t.close();
});
test("an unconfirmed text that is still in the editor: a 2nd loss shows its notice again. After the send, not", async () => {
	const { t, next } = await unconfirmedText();
	t.typed();
	await enter(t);
	t.typed();
	const third = fakeLink({ views: { 1: view([user(1)]) } });
	await reattach(t, next, third);
	assert.deepEqual(t.notices.slice(-3), [LOST, AGAIN, unconfirmed(1)]);
	await enter(t);
	assert.deepEqual([third.sent, t.typed(), t.notices.at(-1)], [[], "one", notSent(1)]);
	void enter(t);
	await until("the send", () => third.sent.length > 0);
	await pause();
	await reattach(t, third, fakeLink({ views: { 1: view([user(1)]) } }));
	assert.deepEqual(t.notices.slice(-2), [LOST, AGAIN]);
	await t.close();
});
test("withdrawn texts that Roam holds: each new screen shows the notice", async () => {
	const screen = { views: { 1: view([user(1)]) }, returned: { 1: [{ said: "mine" }] } };
	const link = fakeLink(screen);
	const t = await openTerminal(link);
	await pause();
	const holds = "Roam holds 1 withdrawn messages. Alt+Up takes them back.";
	assert.deepEqual(t.notices, [holds]);
	await reattach(t, link, fakeLink(screen));
	assert.deepEqual(t.notices.slice(1), [LOST, AGAIN, holds]);
	await t.close();
});
test("an unconfirmed text that the user deletes: the next text goes at the first Enter", async () => {
	const { t, next } = await unconfirmedText();
	assert.equal(t.typed(), "one");
	t.type("");
	t.typed();
	await pause();
	t.type("new");
	void enter(t);
	await until("the send", () => next.sent.length > 0);
	assert.deepEqual(next.sent, ["new"]);
	await t.close();
});
test("an error on an open link: the first Enter sends nothing, also when the screen draws the empty editor first", async () => {
	const link = fakeLink({ views: { 1: view([user(1)]) } });
	const { branch } = link;
	link.branch = (key) => ({ ...branch(key), submit: async () => Promise.reject(new Error("a crash")) });
	const t = await openTerminal(link);
	void t.session.prompt("one");
	await until("the error", () => t.typed() === "one");
	link.branch = branch;
	t.type("");
	t.typed();
	await t.session.prompt("one");
	assert.deepEqual([link.sent, t.typed(), t.notices.at(-1)], [[], "one", notSent(1)]);
	void enter(t);
	await until("the send", () => link.sent.length > 0);
	await t.close();
});
test("the old link: its views, its main and its late errors change nothing", async () => {
	const link = fakeLink({ views: { 1: view([user(1)]) } });
	const { branch } = link;
	const late = Promise.withResolvers();
	link.branch = (key) => ({ ...branch(key), submit: () => late.promise });
	const t = await openTerminal(link);
	void t.session.prompt("mine");
	await until("the run", () => t.session.isStreaming);
	let moved = false;
	void t.moved.then(() => (moved = true));
	await reattach(t, link, fakeLink({ views: { 1: view([user(1)]) } }));
	const before = [t.typed(), t.events.length, t.notices.length];
	link.open = true;
	link.see[1](view([user(1), user(2)], { live: { run: { taskId: 5 } } }));
	link.setMain("2");
	late.reject(new Error("the link closed"));
	await pause();
	assert.deepEqual([t.typed(), t.events.length, t.notices.length], before);
	assert.deepEqual([shown(t), t.session.isStreaming, moved], [["u1"], false, false]);
	await t.close();
});
test("a loss in a run: the run on the screen ends, without a message; its end in the loss is told, and a run that continues shows again", async () => {
	const generation = { message: { role: "assistant", content: [{ type: "text", text: "half an ans" }] } };
	const running = view([user(1)], { live: { run: { taskId: 5 }, generation } });
	const link = fakeLink({ views: { 1: running } });
	const t = await openTerminal(link);
	await until("half an answer", () => t.events.some((e) => e.type === "message_update"));
	t.events.length = 0;
	await reattach(t, link, fakeLink({ views: { 1: view([user(1)]) } }));
	const types = () => t.events.map((e) => e.type).filter((type) => /^(agent_(start|end)|message|turn)/.test(type));
	assert.deepEqual([types(), shown(t), t.session.messages.length], [["agent_end", "agent_start", "turn_start", "agent_end"], ["u1"], 1]);
	t.events.length = 0;
	const next = fakeLink({ views: { 1: running } });
	await reattach(t, link, next);
	await until("the run", () => t.session.isStreaming);
	assert.deepEqual(types()[0], "agent_start");
	await t.close();
});
test("a move in the cut: the new main shows. A move after it ends the program", async () => {
	const link = fakeLink({ views: { 1: view([user(1), user(2)]) } });
	const t = await openTerminal(link);
	let moved = false;
	void t.moved.then(() => (moved = true));
	const next = fakeLink({ main: "7", views: { 7: view([user(1), user(8)]) } });
	await reattach(t, link, next);
	assert.deepEqual([shown(t), moved], [["u1", "u8"], false]);
	next.setMain("1");
	await pause();
	assert.equal(moved, true);
	await t.close();
});
test("other branches: an old run gives no notice again, but news of the cut and withdrawn texts do", async () => {
	const list = [{ conversation: "1" }, { conversation: "2", parent: { conversation: "1", at: 1 } }];
	const held = { 2: [{ said: "withdrawn" }] };
	const link = fakeLink({ list, returned: held, views: { 1: view([user(1)]), 2: view([user(1), user(2)]) } });
	const t = await openTerminal(link);
	await pause();
	link.see[2](view([user(1), user(2), user(3)], { live: { run: { taskId: 5 } } }));
	await until("the notices", () => t.notices.length === 2);
	assert.match(t.notices.join(), /withdrawn.*"u3"/);
	const views = { 1: view([user(1)]), 2: view([user(1), user(2), user(3)], { live: { run: { taskId: 5 } } }) };
	const next = fakeLink({ list, returned: held, views });
	await reattach(t, link, next);
	const [withdrawn] = t.notices.filter((text) => /withdrawn/.test(text));
	assert.deepEqual(t.notices.slice(2), [LOST, AGAIN, withdrawn]); // Roam still holds it
	const news = { list: [...list, { conversation: "4", parent: { conversation: "1", at: 1 } }], returned: held };
	const later = { 1: view([user(1)]), 2: view([user(1), user(2), user(3), user(5)]), 4: view([user(1), user(6)]) };
	await reattach(t, next, fakeLink({ ...news, views: later }));
	const rest = t.notices.slice(7).filter((text) => text !== withdrawn);
	assert.equal(rest.length, 2);
	assert.match(rest.join(), /: "u5".*: "u6"/);
	await t.close();
});
test("a new session has the same refusals, and a model call from it counts", async () => {
	const link = fakeLink({ views: { 1: view([user(1)]) } });
	const t = await openTerminal(link);
	const old = t.session;
	await reattach(t, link, fakeLink({ views: { 1: view([user(1)]) } }));
	assert.notEqual(t.session, old);
	t.notices.length = 0;
	await t.runtime.newSession();
	await t.session.compact();
	t.session.sessionManager.appendLabelChange("x", "y");
	assert.deepEqual(t.notices, ["Not in pi-roam yet: /new", "Not in pi-roam yet: compaction by an extension", "Not in pi-roam yet: labels"]);
	for (const { modelRuntime, agent } of [old, t.session]) {
		await assert.rejects(modelRuntime.completeSimple(), /never calls a model/);
		assert.throws(() => agent.streamFunction(), /never calls a model/);
	}
	assert.equal(t.blockedCalls(), 4);
	await t.close();
});
test("a follow that fails on an open link: the link closes, so that the program attaches again", async () => {
	const link = fakeLink({ views: { 1: view([user(1)]) } });
	const { branch } = link;
	link.branch = (key) => ({ ...branch(key), onReturned: async () => Promise.reject(new Error("a crash")) });
	const t = await openTerminal(link);
	assert.equal(link.isOpen(), false);
	await t.close();
});
test("another session: what the user knows of the first one, and its open calls, give no notice and hide none", async () => {
	const first = fakeLink({ views: { 1: view([user(1), user(2), user(3)]) }, mayConfigure: () => true });
	const { branch } = first;
	first.branch = (key) => ({ ...branch(key), compact: () => new Promise(() => {}) });
	const t = await openTerminal(first);
	t.editor.onSubmit = () => {};
	void t.editor.onSubmit("/compact");
	await pause();
	const list = [{ conversation: "1" }, { conversation: "7", parent: { conversation: "1", at: 1 } }];
	const next = fakeLink({ views: { 1: view([user(1)]), 7: view([user(1)]) }, list });
	await t.change(await t.read(next));
	await pause();
	assert.deepEqual([shown(t), t.notices], [["u1"], []]);
	next.see[7](view([user(1), user(3, "news")]));
	await pause();
	assert.deepEqual(t.notices, ['There is activity on another branch of this session: "news". Go to it with /tree.']);
	await reattach(t, next, fakeLink({ views: { 1: view([user(1)]) } }));
	assert.deepEqual(t.notices.slice(1), [LOST, AGAIN]);
	await t.close();
});
