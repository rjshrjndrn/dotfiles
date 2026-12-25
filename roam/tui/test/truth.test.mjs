// What the screen shows is what Roam has: chat, model, level, name, compaction. On the real server, with a second client.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { FooterComponent, initTheme } from "@earendil-works/pi-coding-agent";
import { attach } from "../src/link.mjs";
import { clean } from "../src/mirror.mjs";
import { chat } from "./chat.mjs";
import { startRoam, TREE } from "./fixture.ts";
import { openTerminal, until } from "./terminal.mjs";

let roam, link, peer, terminal, session;
const attached = async () => {
	link = await attach(roam);
	terminal = await openTerminal(link);
	session = terminal.session;
};
/** The footer of pi, as the user reads it. */
const FOOTER = { getGitBranch: () => null, getExtensionStatuses: () => new Map(), getAvailableProviderCount: () => 1 };
const footer = () => clean(new FooterComponent(session, FOOTER).render(110).join("\n"));
const sees = (text) => until(`the footer shows ${text}: ${footer()}`, () => footer().includes(text));
const model = (name, thinking) => ({ provider: peer.models()[0].provider, model: name, thinking });
const rows = () => terminal.sessionManager.getEntries().map((e) => e.message);
const chats = () => rows().filter((m) => m.role === "custom").map((m) => m.content);

before(async () => {
	initTheme("dark");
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
	const events = terminal.events.filter((e) => e.type !== "thinking_level_changed").map((e) => `${e.type} ${e.message?.role}`);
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

test("footer: model, level and context window are Roam's, live, also when another client changes them", async () => {
	await sees("faux-1");
	const main = peer.branch(link.main());
	assert.match(footer(), /%\/128k /);
	assert.doesNotMatch(footer(), /thinking|faux-1 •/);
	const events = terminal.events.length;
	await main.setModel(model("faux-thinking", "xhigh"));
	await sees("faux-thinking • xhigh");
	assert.deepEqual(terminal.events.slice(events).map((e) => e.type), ["thinking_level_changed"]); // pi draws at this event
	await main.setModel(null);
	await sees("no-model");
	await main.setModel(model("faux-thinking", "off"));
	await sees("faux-thinking • thinking off");
	assert.deepEqual(terminal.notices, []);
	await session.prompt("with the other model");
	await sees("faux-thinking • thinking off");
});
test("footer: a model that Roam does not list, and no model", async () => {
	const models = {};
	const tell = (value) => models[link.main()](value);
	const branch = (key) => ({ ...link.branch(key), onModel: async (on) => void (models[key] = on) });
	const other = await openTerminal({ ...link, branch });
	const { state } = other.agent;
	const shown = async (id) => {
		await until(id, () => state.model.id === id);
		return [state.model.contextWindow, state.thinkingLevel];
	};
	assert.deepEqual(await shown("no-model"), [0, "off"]);
	tell(model("gone\x1b[2J", "max"));
	assert.deepEqual(await shown("gone"), [0, "max"]);
	tell(null);
	assert.deepEqual(await shown("no-model"), [0, "off"]);
	link.onModels(() => terminal.agent.showModel());
	await other.close();
});
test("footer: after a /tree select, it shows the model of the new branch", async () => {
	await peer.branch(link.main()).setModel(model("faux-thinking", "low"));
	await sees("faux-thinking • low");
	const [first] = terminal.sessionManager.getEntries();
	await session.navigateTree(first.id, {});
	await sees("faux-thinking • low");
	await peer.branch(link.main()).setModel(model("faux-1", "off"));
	await sees("faux-1");
});
test("footer: a new attach shows Roam's model again", async () => {
	link.close();
	await link.closed;
	terminal.lose();
	link = await attach(roam);
	await peer.branch(link.main()).setModel(model("faux-thinking", "high"));
	await terminal.show(await terminal.read(link));
	session = terminal.session;
	await sees("faux-thinking • high");
	assert.match(footer(), /%\/128k /);
});
