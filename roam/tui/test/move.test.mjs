// A move when Roam answers late, not at all, or in another order. The link is a stand-in.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BARE, openTerminal, select, until } from "./terminal.mjs";

const user = (id) => ({ id, kind: "pi.user", model: [{ role: "user", content: `u${id}`, timestamp: id }] });
const view = (entries, live = {}) => ({ entries, docs: { "pi.live": live } });
const pause = (ms = 30) => new Promise((r) => setTimeout(r, ms));

const MAYBE_OWN = "The session moved: your move in /tree came late, or another client moved it. Start again.";

/** A terminal on branch 1 with the entries 1 to 3. `move` answers for Roam. */
async function open(move, { limit } = {}) {
	const old = [user(1), user(2), user(3)];
	const views = {};
	const sent = [];
	let main = "1";
	let onMain;
	let onBranches;
	const branch = (key) => ({
		...BARE,
		history: async () => (key === "1" ? old : old.slice(0, 1)),
		newest: async () => 0,
		submit: async (parts) => void sent.push([key, parts.join("")]),
		abort: async () => {
			throw new Error("no answer");
		},
		onReturned: async () => {},
		onView: async (on) => {
			views[key] = on;
			on(view(key === "1" ? old : old.slice(0, 1)));
		},
	});
	const link = {
		...BARE,
		...{ limit, isOpen: () => true, closed: new Promise(() => {}), main: () => main, branch },
		onMain: async (on) => (onMain = on),
		tree: { onBranches: async (on) => (onBranches = on), mayMove: () => true, move: () => move(roam) },
	};
	const root = { conversation: "1" };
	const roam = {
		setMain: (key) => {
			main = key;
			onMain();
		},
		fork: () => onBranches([root, { conversation: "4", parent: { conversation: "1", at: 1 } }]),
	};
	const terminal = await openTerminal(link);
	onBranches([root]);
	const state = { ended: false };
	terminal.moved.then((why) => (state.ended = why));
	const pi = terminal.sessionManager;
	const screen = () => pi.buildSessionContext().messages.map((m) => m.content[0].text);
	const { session } = terminal;
	return { ...terminal, state, roam, sent, screen, see: (key, v) => views[key](v), go: () => select(session, pi.getEntries()[1].id) };
}

test("main and the list come after the answer, and views of the new branch come first", async () => {
	const t = await open(async (roam) => {
		setTimeout(async () => {
			roam.fork();
			await pause();
			t.see("4", view([user(1), user(5)]));
			roam.setMain("4");
		}, 50);
		return "4";
	});
	// pi clears the screen in the turn of the answer, so an event before that would not show.
	let drawn = false;
	t.session.subscribe((e) => e.type === "message_end" && assert.ok(drawn));
	const answer = await t.go();
	for (let n = 0; n < 20; n++) await null;
	drawn = true;
	assert.deepEqual(answer, { cancelled: false, editorText: "u2", summaryEntry: undefined });
	await t.agent.waitForIdle();
	await until("u5", () => t.screen().length === 2);
	assert.deepEqual(t.screen(), ["u1", "u5"]);
	// The new entry is an event for the screen, after pi drew the history again.
	assert.equal(t.events.filter((e) => e.type === "message_end").length, 1);
	assert.deepEqual(t.notices, []);
	assert.equal(t.state.ended, false);
	await t.close();
});
for (const [name, live] of [["a run", { run: { taskId: 1 } }], ["a run that is over already", {}]])
	test(`${name} on the branch left: 1 notice, and nothing draws on the screen`, async () => {
		const t = await open(async (roam) => {
			roam.fork();
			roam.setMain("4");
			return "4";
		});
		await t.go();
		const late = view([user(1), user(2), user(3), user(6)], live);
		for (const v of [late, late]) t.see("1", v);
		await t.agent.waitForIdle();
		const drawn = t.events.filter((e) => e.type !== "session_info_changed");
		assert.deepEqual([t.screen(), t.session.isStreaming, drawn], [["u1"], false, []]);
		assert.deepEqual(t.notices, ['There is activity on another branch of this session: "u6". Go to it with /tree.']);
		t.see("1", view([user(1), user(2), user(3), user(6)]));
		t.see("1", view([user(1), user(2), user(3), user(6), user(7)]));
		await t.agent.waitForIdle();
		assert.equal(t.notices.length, 2, "the next one gives a notice again");
		await t.close();
	});
test("a prompt typed during a move goes to the new branch", async () => {
	const gate = Promise.withResolvers();
	const t = await open(async (roam) => {
		await gate.promise;
		roam.fork();
		roam.setMain("4");
		return "4";
	});
	const going = t.go();
	await pause();
	void t.session.prompt("typed").catch(() => {});
	await pause();
	assert.deepEqual(t.sent, []);
	gate.resolve();
	assert.equal((await going).cancelled, false);
	await until("the send", () => t.sent.length > 0);
	assert.deepEqual(t.sent, [["4", "typed"]]);
	await t.close();
});
test("an error of a move that is not done: a notice, no second call, and the terminal stays", async () => {
	let calls = 0;
	const t = await open(async () => {
		calls++;
		throw new Error("The session is busy: \x1b[2Ja run is active.");
	});
	assert.deepEqual(await t.go(), { cancelled: true });
	assert.deepEqual([calls, t.screen(), t.state.ended], [1, ["u1", "u2", "u3"], false]);
	assert.deepEqual(t.notices, ["Roam did not move the session: The session is busy: a run is active."]);
	await t.session.prompt("on the old branch").catch(() => {});
	assert.deepEqual(t.sent, [["1", "on the old branch"]]);
	await t.close();
});
for (const when of ["before", "after"])
	test(`an error of a move that is done, main changes ${when} it: the terminal ends`, async () => {
		const t = await open(async (roam) => {
			if (when === "before") roam.setMain("4");
			else setTimeout(() => roam.setMain("4"), 30);
			throw new Error("the worker ended");
		});
		assert.deepEqual(await t.go(), { cancelled: true });
		assert.equal(t.notices.length, 1);
		await until("the end", () => t.state.ended);
		assert.equal(t.state.ended, MAYBE_OWN);
		await t.close();
	});
test("another client moves the session during the move: the terminal ends", async () => {
	const t = await open(async (roam) => {
		roam.setMain("9");
		return "4";
	});
	assert.deepEqual(await t.go(), { cancelled: true });
	await until("the end", () => t.state.ended);
	await t.close();
});
test("a move after the limit: the result is unknown, and the end names the move of the user", async () => {
	const late = Promise.withResolvers();
	const t = await open(() => late.promise, { limit: 200 });
	assert.deepEqual(await t.go(), { cancelled: true });
	assert.deepEqual(t.notices, ["Result of the move unknown: Roam gave no answer in 0.2 s. If the session moves late, this terminal ends."]);
	assert.equal(t.state.ended, false);
	t.roam.setMain("4");
	late.resolve("4");
	await until("the end", () => t.state.ended);
	assert.equal(t.state.ended, MAYBE_OWN);
	await t.close();
});
test("a move of another client after a good move of the user: the end names only the other client", async () => {
	let calls = 0;
	const t = await open(async (roam) => {
		if (calls++ === 0) throw new Error("busy");
		roam.fork();
		roam.setMain("4");
		return "4";
	});
	assert.deepEqual(await t.go(), { cancelled: true });
	assert.equal((await t.go()).cancelled, false);
	t.roam.setMain("9");
	await until("the end", () => t.state.ended);
	assert.equal(t.state.ended, "Another client moved the session. Start again.");
	await t.close();
});
test("a stop that fails: the session does not move", async () => {
	let calls = 0;
	const t = await open(async () => calls++);
	t.see("1", view([user(1), user(2), user(3)], { run: { taskId: 1 } }));
	await until("the run", () => t.session.isStreaming);
	assert.deepEqual(await t.go(), { cancelled: true });
	assert.deepEqual([calls, t.session.isStreaming], [0, true]);
	assert.match(t.notices.join("|"), /Roam did not stop the run: no answer.*did not move/);
	await t.close();
});
test("a run that fails on the new branch gives its reason, and an old failure there does not", async () => {
	const t = await open(async (roam) => {
		roam.fork();
		await pause();
		t.see("4", view([user(1)], { runFailure: { taskId: 7, reason: "model_error", detail: "old" } }));
		roam.setMain("4");
		return "4";
	});
	await t.go();
	await t.agent.waitForIdle();
	assert.deepEqual(t.notices, []);
	t.see("4", view([user(1)], { runFailure: { taskId: 8, reason: "model_error", detail: "new" } }));
	await t.agent.waitForIdle();
	assert.deepEqual(t.notices, ["The run on Roam failed: new"]);
	await t.close();
});
