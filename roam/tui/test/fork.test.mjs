// /fork and /clone on the real server, with a second client that reads what Roam has.
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { callAnswer } from "@earendil-works/pi-roam/v1/testing";
import { requestsOf, slowTool, TREE } from "./fixture.ts";
import { CHANGES, open as openLive } from "./live.mjs";
import { fork, select, until } from "./terminal.mjs";

const NO_FORK = "This server has no fork. Use /tree for a branch in this session.";
const UNKNOWN = "Fork result unknown. See /resume: an empty session can exist.";
const plugins = [TREE];
async function open(t, script, options) {
	const s = await openLive(t, script, { plugins, ...options });
	if ((options?.plugins ?? plugins)[0] === TREE) await until("the fork", () => s.live.link.hasFork());
	return s;
}
const sessions = async ({ peer }) => (await peer.sessions()).map(({ name }) => name).sort();
/** pi's id of a prompt, as the list of /fork has it. */
const idOf = (s, text) => s.session.getUserMessagesForForking().find((message) => message.text === text).entryId;

test("/fork: the copy ends before the message, which is in the editor. The first session stays", async (t) => {
	const s = await open(t, ["ONE", callAnswer("codemode", { code: "return 6 * 7;" }), "TWO", "THREE", "FOUR"]);
	for (const text of ["first", "use the tool", "third"]) await s.session.prompt(text);
	const before = await s.peer.history();
	assert.equal((await fork(s, idOf(s, "third"))).cancelled, false);
	assert.deepEqual([s.shown(), s.typed(), s.notices], [["first", "use the tool"], "third", [CHANGES]]);
	assert.notEqual(s.at(), s.roam.session);
	await until("the name", () => s.sessionManager.getSessionName() === "Demo (fork)");
	assert.deepEqual(await s.live.link.folder(), await s.peer.folder());
	s.type("");
	await s.session.prompt("third, in other words");
	const request = JSON.parse(requestsOf(s.roam).at(-1)).filter(({ role }) => role !== "system");
	assert.deepEqual(request.map(({ role }) => role), ["user", "assistant", "user", "assistant", "toolResult", "assistant", "user"]);
	assert.equal(s.session.messages.at(-1).content[0].text, "THREE");
	assert.deepEqual(await s.peer.history(), before);
});
test("/fork at the first message: a new session as with /new, and the message in the editor", async (t) => {
	const s = await open(t, ["ONE", "TWO"]);
	await s.session.prompt("first");
	await fork(s, idOf(s, "first"));
	assert.deepEqual([s.shown(), s.typed(), (await sessions(s)).length], [[], "first", 2]);
	s.type("");
	await s.session.prompt("a better question");
	assert.equal(s.session.messages.at(-1).content[0].text, "ONE");
});
test("/clone in a run: all messages, the run goes on, and a text typed in the meantime stays", async (t) => {
	const s = await open(t, ["ONE", slowTool]);
	await s.session.prompt("first");
	void s.session.prompt("slow");
	await until("the tool", () => s.agent.state.pendingToolCalls.size > 0 && s.unsent().length === 0);
	const before = await s.peer.history();
	const cloned = fork(s);
	s.type("typed in the meantime");
	await cloned;
	assert.deepEqual([s.shown(), s.typed()], [["first", "slow"], "typed in the meantime"]);
	await until("no run in the copy", () => !s.session.isStreaming);
	assert.deepEqual([await s.peer.history(), s.running()], [before, true]);
	await s.peer.abort();
	await until("the end", () => !s.running());
});
test("/fork on another branch: the copy has that branch", async (t) => {
	const s = await open(t, ["ONE", "TWO", "THREE"]);
	for (const text of ["first", "old branch", "old end"]) await s.session.prompt(text);
	const [end, old] = [idOf(s, "old end"), idOf(s, "old branch")];
	await until("the tree", () => s.agent.hasTree);
	await select(s.session, old);
	await s.session.prompt("new branch");
	await fork(s, end);
	assert.deepEqual([s.shown(), s.typed()], [["first", "old branch"], "old end"]);
});
/** The plugin of before: `/tree` only. */
function oldPlugin(t) {
	const folder = mkdtempSync(join(tmpdir(), "roam-old-tree-"));
	t.after(() => rmSync(folder, { recursive: true }));
	const old = join(folder, "tree");
	cpSync(TREE, old, { recursive: true, filter: (path) => !path.endsWith("server.ts") });
	symlinkSync(fileURLToPath(new URL("../../node_modules", import.meta.url)), join(folder, "node_modules"));
	return `${old}/`;
}
for (const [what, list] of [["no plugin", () => []], ["the old plugin", (t) => [oldPlugin(t)]]])
	test(`${what}: /fork and /clone are refused, and nothing changes`, async (t) => {
		const s = await open(t, ["ONE", "TWO"], { plugins: list(t) });
		for (const text of ["first", "second"]) await s.session.prompt(text);
		if (what === "the old plugin") await until("the tree", () => s.agent.hasTree);
		s.type("my draft");
		for (const id of [idOf(s, "second"), undefined]) assert.equal((await fork(s, id)).cancelled, true);
		assert.deepEqual([s.notices, await sessions(s), s.typed()], [[NO_FORK, NO_FORK], ["Demo"], "my draft"]);
		if (what === "no plugin") return;
		await select(s.session, idOf(s, "second"));
		assert.deepEqual(s.shown(), ["first"]);
	});
test("a viewer: refused, and Roam has no new session", async (t) => {
	const s = await open(t, ["ONE", "TWO"], { role: "viewer" });
	for (const text of ["first", "second"]) await s.send(text);
	await until("the answers", () => s.session.messages.length === 4);
	for (const id of [idOf(s, "first"), idOf(s, "second"), undefined]) assert.equal((await fork(s, id)).cancelled, true);
	const why = "You have no right to make a session here.";
	const refused = `Roam did not open another session: ${why}`;
	assert.deepEqual([s.notices, await sessions(s)], [[why, refused, refused], ["Demo"]]);
});
test("refused while Roam did not confirm a text, and without a model", async (t) => {
	const s = await open(t, ["ONE"]);
	await s.session.prompt("first");
	s.proxy.up = false;
	void s.session.prompt("not confirmed");
	await until("the send", () => s.unsent().length === 1);
	assert.equal((await fork(s)).cancelled, true);
	assert.deepEqual(s.notices, ["Roam did not confirm 1 messages. Send or delete them first."]);
	s.proxy.cut();
	await s.again();
	s.typed();
	s.type("");
	s.typed();
	await new Promise(setImmediate);
	await until("the fork", () => s.live.link.hasFork());
	await s.peer.setModel(null);
	await until("no model", () => s.agent.state.model.id === "no-model");
	assert.equal((await fork(s)).cancelled, true);
	assert.deepEqual([s.notices.at(-1), await sessions(s)], ["This session has no model. Use /model, then /clone.", ["Demo"]]);
});
test("a lost answer: a notice after the new attach, the old session with the draft, and 1 whole copy", async (t) => {
	const s = await open(t, ["ONE", "TWO"]);
	await s.session.prompt("first");
	const { link } = s.live;
	const call = link.fork;
	link.fork = (...args) => {
		s.proxy.down = false;
		return call(...args);
	};
	const cloned = fork(s);
	await until("the copy", async () => (await sessions(s)).length === 2);
	s.type("my draft");
	s.proxy.cut();
	assert.equal((await cloned).cancelled, true);
	await s.again();
	assert.deepEqual([s.at(), s.typed(), s.shown(), s.count(UNKNOWN)], [s.roam.session, "my draft", ["first"], 1]);
	await new Promise((r) => setTimeout(r, 300));
	assert.deepEqual(await sessions(s), ["Demo", "Demo (fork)"]);
	const { workspace } = (await s.peer.sessions()).find(({ name }) => name === "Demo (fork)");
	await until("the whole copy", async () => (await s.saidIn(workspace)).join() === "first");
});
for (const [what, code, notice] of [
	["an error after the make", "roamtui.tree.unknown", UNKNOWN],
	["an error of the link", "unavailable", UNKNOWN],
	["a refusal", "invalid", "Roam did not open another session: why"],
])
	test(`${what}: a true notice, and the terminal stays`, async (t) => {
		const s = await open(t, ["ONE"]);
		await s.session.prompt("first");
		let calls = 0;
		s.live.link.fork = async () => {
			calls++;
			throw Object.assign(new Error("why"), { code });
		};
		s.type("my draft");
		assert.equal((await fork(s)).cancelled, true);
		assert.deepEqual([s.notices, calls, s.at(), s.typed()], [[notice], 1, s.roam.session, "my draft"]);
	});
test("the copy is there and its attach fails: the notice, and the old session goes on", async (t) => {
	let trick = () => {};
	const s = await open(t, ["ONE", "TWO"], { opened: () => trick() });
	await s.session.prompt("first");
	trick = () => {
		trick = () => {};
		throw Object.assign(new Error("no attach"), { code: "forbidden" });
	};
	assert.equal((await fork(s)).cancelled, true);
	assert.deepEqual([s.notices, s.at()], [[CHANGES, UNKNOWN], s.roam.session]);
	await s.session.prompt("still here");
	assert.deepEqual(s.shown(), ["first", "still here"]);
});
