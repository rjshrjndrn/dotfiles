// What the screen reads from Roam at an attach, and what it keeps from before a loss. The link is a stand-in.
import assert from "node:assert/strict";
import { test } from "node:test";
import { openTerminal, said, until } from "./terminal.mjs";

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
			submit: async (text) => void link.sent.push(text),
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
