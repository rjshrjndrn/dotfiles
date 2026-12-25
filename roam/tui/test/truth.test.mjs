// What the screen shows is what Roam has: chat, model, level, name, compaction. On the real server, with a second client.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { attach } from "../src/link.mjs";
import { chat } from "./chat.mjs";
import { startRoam, TREE } from "./fixture.ts";
import { openTerminal, until } from "./terminal.mjs";

let roam, link, peer, terminal, session;
const attached = async () => {
	link = await attach(roam);
	terminal = await openTerminal(link);
	session = terminal.session;
};
const rows = () => terminal.sessionManager.getEntries().map((e) => e.message);
const chats = () => rows().filter((m) => m.role === "custom").map((m) => m.content);

before(async () => {
	roam = await startRoam(["ONE", "TWO", "THREE", "FOUR", "FIVE", "SIX", "SEVEN"], { plugins: [TREE] });
	peer = await attach(roam);
	await chat(roam, peer.main(), "before the attach");
	await attached();
});
after(async () => {
	await terminal?.close();
	for (const one of [link, peer]) one?.close();
	await roam?.close();
});

test("chat: the messages show in the history and live, start no run, and Up does not offer them", async () => {
	const name = chats()[0]?.split(":")[0];
	assert.deepEqual(chats(), [`${name}: before the attach`]);
	await chat(roam, peer.main(), "live");
	await until("the live chat", () => chats().length === 2);
	assert.deepEqual(chats(), [`${name}: before the attach`, `${name}: live`]);
	const events = terminal.events.map((e) => [e.type, e.message?.role].filter(Boolean).join(" "));
	assert.deepEqual(events, ["message_start custom"]);
	terminal.editor.handleInput("\x1b[A");
	assert.equal(terminal.typed(), "");
	await session.prompt("a prompt");
	assert.deepEqual(rows().map((m) => m.role), ["custom", "custom", "user", "assistant"]);
});
test("chat: a select of a chat message in /tree goes after it, and gives no text to the editor", async () => {
	const { id } = terminal.sessionManager.getEntries()[1];
	await until("the tree plugin", () => terminal.agent.hasTree);
	const result = await session.navigateTree(id, {});
	assert.deepEqual([result.cancelled, result.editorText], [false, undefined]);
	assert.equal(terminal.sessionManager.getLeafId(), id);
	assert.deepEqual((await peer.branch(link.main()).history()).map((e) => e.kind), ["pi.sessions.chat", "pi.sessions.chat"]);
});
