// Roam's view is only the newest 50 to 100 entries. After a pause (Ctrl+Z), the entries before it are read apart.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BARE, openTerminal, said, until } from "./terminal.mjs";

const user = (id) => ({ id, kind: "pi.user", model: [{ role: "user", content: `p${id}`, timestamp: id }] });
const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
/** The view of a conversation with the entries 1 to `last`, of which it holds those from `from` on. */
const view = (from, last, live = {}) => ({
	...{ entries: range(from, last).map(user), docs: { "pi.live": live } },
	...(from > 1 ? { before: from - 1 } : {}),
});

/** A terminal that knows the entries 1 and 2. `read` answers for the entries of the gap. */
async function open(read) {
	const reads = [];
	let see;
	const link = {
		...BARE,
		...{ isOpen: () => true, main: () => "1", onMain: async () => {}, branch: () => link },
		newest: async () => 0,
		submit: async () => {},
		onReturned: async () => {},
		closed: new Promise(() => {}),
		onView: async (on) => {
			see = on;
			on(view(1, 2));
		},
		history: async (from = 1, to = 2) => {
			reads.push([from, to]);
			return (await read?.(from, to)) ?? range(from, to).map(user);
		},
	};
	const terminal = await openTerminal(link);
	const shown = () => said(terminal.sessionManager.getEntries().map((e) => e.message));
	return { ...terminal, reads, shown, see: (...v) => see(view(...v)) };
}
const prompts = (last) => range(1, last).map((id) => `p${id}`);

for (const last of [12, 250])
	test(`gap: the ${last - 7} entries before the view come first, in order, 1 time`, async () => {
		const t = await open();
		t.see(last - 4, last);
		await t.agent.waitForIdle();
		assert.deepEqual(t.shown(), prompts(last));
		assert.deepEqual(t.reads, [[3, last - 5]]);
		assert.equal(t.session.isStreaming, false);
		await t.close();
	});
test("gap: a view that follows the last one needs no read", async () => {
	const t = await open();
	t.see(3, 6);
	await t.agent.waitForIdle();
	assert.deepEqual([t.shown(), t.reads], [prompts(6), []]);
	await t.close();
});
test("gap: views and a prompt during the read keep the order, and the run ends after the gap", async () => {
	const gate = Promise.withResolvers();
	const t = await open((from) => (from === 3 ? gate.promise : undefined));
	t.see(8, 12);
	await until("the read", () => t.reads.length === 1);
	t.see(9, 13);
	t.see(20, 24);
	const sent = t.session.prompt("typed in the gap");
	await new Promise((r) => setTimeout(r, 50));
	assert.deepEqual(t.shown(), prompts(2));
	assert.equal(t.events.some((e) => e.type === "agent_end"), false);
	gate.resolve();
	await sent;
	assert.deepEqual(t.shown(), prompts(24));
	assert.equal(t.session.isStreaming, false);
	await t.close();
});
test("gap: a failed read gives a notice, and the view still shows", async () => {
	const t = await open(async () => Promise.reject(new Error("no answer")));
	t.see(8, 12);
	await t.agent.waitForIdle();
	assert.deepEqual(t.shown(), ["p1", "p2", "p8", "p9", "p10", "p11", "p12"]);
	assert.equal(t.notices.length, 1);
	assert.match(t.notices[0], /Some messages do not show here.*no answer/s);
	await t.close();
});
