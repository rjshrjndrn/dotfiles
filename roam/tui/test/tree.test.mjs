// /tree with the real server and the tree plugin: pi's calls for a select, in its order.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { attach } from "../src/link.mjs";
import { messagesOf } from "../src/mirror.mjs";
import { slowTool, startRoam, TREE } from "./fixture.ts";
import { openTerminal, select, until } from "./terminal.mjs";

let roam, link, peer, terminal, session;
let branches = [];
const views = new Map();
const text = ({ content }) => (typeof content === "string" ? content : content.map((c) => c.text ?? c.name).join(""));
/** The messages that pi draws. */
const screen = () => terminal.sessionManager.buildSessionContext().messages.map(text);
const entry = (words) => terminal.sessionManager.getEntries().find((e) => text(e.message) === words).id;
const roamSaid = async (key) => (await peer.branch(key).history()).flatMap(messagesOf).map(text);
const send = (key, words) => peer.branch(key).submit(words, "followUp", crypto.randomUUID());
const running = (key) => views.get(key)?.docs["pi.live"]?.run !== undefined;
const starts = () => terminal.events.filter((e) => e.type === "agent_start").length;

before(async () => {
	roam = await startRoam(["ONE", "TWO", "THREE", slowTool, slowTool], { plugins: [TREE] });
	peer = await attach(roam);
	await peer.tree.onBranches((list) => {
		for (const { conversation: key } of list.slice(branches.length)) void peer.branch(key).onView((v) => views.set(key, v));
		branches = list;
	});
	for (const [words, answer] of [["first", "ONE"], ["second", "TWO"]]) {
		await send("1", words);
		await until(answer, async () => (await roamSaid("1")).includes(answer));
	}
	link = await attach(roam);
	terminal = await openTerminal(link);
	session = terminal.session;
	await until("the tree", () => terminal.agent.hasTree);
});
after(async () => {
	await terminal?.close();
	for (const one of [link, peer]) one?.close();
	await roam?.close();
});

test("an old user message: its text comes to the editor, and the send makes the branch grow", async () => {
	const result = await select(session, entry("second"));
	assert.deepEqual([result.cancelled, result.editorText], [false, "second"]);
	assert.deepEqual(screen(), ["first", "ONE"]);
	assert.equal(branches.length, 2);
	assert.equal(link.main(), branches[1].conversation);
	await session.prompt("second, new words");
	assert.equal(session.isStreaming, false);
	assert.deepEqual(screen(), ["first", "ONE", "second, new words", "TWO"]);
	assert.deepEqual(await roamSaid(link.main()), screen());
	assert.deepEqual(await roamSaid("1"), ["first", "ONE", "second", "TWO"]);
});
test("an old answer: the editor gets nothing", async () => {
	const result = await select(session, entry("ONE"));
	assert.deepEqual([result.cancelled, result.editorText], [false, undefined]);
	assert.deepEqual(screen(), ["first", "ONE"]);
	assert.equal(link.main(), branches[2].conversation);
});
test("back to the branch left: its text shows, no new branch, and a prompt there ends its run", async () => {
	const old = terminal.sessionManager.getEntries().filter((e) => text(e.message) === "TWO")[0].id;
	assert.equal((await select(session, old)).cancelled, false);
	assert.deepEqual(screen(), ["first", "ONE", "second", "TWO"]);
	assert.deepEqual([link.main(), branches.length], ["1", 3]);
	await session.prompt("third");
	assert.equal(session.isStreaming, false);
	assert.deepEqual(screen().slice(-2), ["third", "THREE"]);
	assert.deepEqual(await roamSaid("1"), screen());
});
test("a select in a run: the run stops, then the session moves; the text withdrawn stays in sight", async () => {
	void session.prompt("slow");
	await until("the slow tool", () => views.get("1").docs["pi.live"]?.tools?.length && session.isStreaming);
	await session.prompt("still in the queue", { streamingBehavior: "followUp" });
	await until("the queue", () => views.get("1").docs["pi.inbox"]?.items.length === 1);
	terminal.notices.length = 0;
	assert.equal((await select(session, entry("ONE"))).cancelled, false);
	assert.equal(running("1"), false);
	assert.deepEqual(screen(), ["first", "ONE"]);
	assert.equal(link.main(), branches[2].conversation, "the empty branch from before");
	const notice = 'Roam holds 1 withdrawn messages of another branch: "still in the queue". Go to it with /tree, and take them back on the web page.';
	await until("the notice", () => terminal.notices.includes(notice));
	await session.prompt("on the empty branch");
	assert.deepEqual(screen(), ["first", "ONE", "on the empty branch", "TWO"]);
});
test("a message to a branch that is not main: 1 notice, and the screen stays", async () => {
	const key = branches[1].conversation;
	const [before, runs] = [screen(), starts()];
	terminal.notices.length = 0;
	await send(key, "stray");
	await until("THREE", async () => (await roamSaid(key)).at(-1) === "THREE");
	await until("the tree has it", () => terminal.sessionManager.getEntries().filter((e) => text(e.message) === "THREE").length === 2);
	assert.deepEqual([screen(), starts(), session.isStreaming], [before, runs, false]);
	assert.equal(terminal.notices.length, 1);
	assert.match(terminal.notices[0], /another branch.*\/tree/);
	// The next one gives a notice again, and the user can go there.
	const at = terminal.sessionManager.getEntries().findLast((e) => text(e.message) === "THREE").id;
	assert.equal((await select(session, at)).cancelled, false);
	assert.deepEqual([link.main(), screen().slice(-2)], [key, ["stray", "THREE"]]);
	assert.equal(branches.length, 3);
});
test("a person who may write but not configure: a select in a run does not stop the run", async () => {
	const other = await attach({ ...roam, token: await roam.tokenOf("participant") });
	const guest = await openTerminal(other);
	await until("the tree", () => guest.agent.hasTree);
	const main = link.main();
	void session.prompt("slow again");
	await until("the slow tool", () => views.get(main).docs["pi.live"]?.tools?.length && guest.session.isStreaming);
	const id = guest.sessionManager.getEntries()[1].id;
	assert.deepEqual(await select(guest.session, id), { cancelled: true });
	assert.match(guest.notices.at(-1), /right to configure/);
	assert.deepEqual([running(main), link.main()], [true, main]);
	await guest.close();
	other.close();
	await session.abort();
});
test("a person who may only read: the program starts, and a send, a Stop and a move are refused", async () => {
	const other = await attach({ ...roam, token: await roam.tokenOf("viewer") });
	const guest = await openTerminal(other);
	await until("the tree", () => guest.agent.hasTree);
	const main = link.main();
	assert.deepEqual(guest.sessionManager.buildSessionContext().messages.map(text), screen());
	const said = () => roamSaid(main);
	const before = await said();
	const refused = "The message is in the editor again. Look in the session before you send it again. Roam did not confirm it: you may only read this session";
	await guest.session.prompt("not allowed");
	assert.deepEqual([guest.notices, guest.typed()], [[refused], "not allowed"]);
	assert.deepEqual([guest.session.isStreaming, await said()], [false, before]);

	void session.prompt("slow for the reader");
	await until("the slow tool", () => views.get(main).docs["pi.live"]?.tools?.length && guest.session.isStreaming);
	guest.notices.length = 0;
	guest.type("");
	guest.typed();
	await new Promise(setImmediate); // the user deleted the first text, so the next one goes at the first Enter
	await guest.session.prompt("not allowed too");
	await guest.session.abort();
	assert.deepEqual(await select(guest.session, guest.sessionManager.getEntries()[1].id), { cancelled: true });
	assert.deepEqual(guest.notices, [
		refused,
		"Roam did not stop the run: you may only read this session",
		"You cannot move this session: you have no right to configure it.",
	]);
	assert.deepEqual([running(main), link.main(), views.get(main).docs["pi.inbox"]?.items ?? []], [true, main, []]);
	await session.abort();
	await until("the end of the run", () => !guest.session.isStreaming);
	await guest.close();
	other.close();
});
test("a move by another client ends this terminal", async () => {
	let ended = false;
	terminal.moved.then(() => (ended = true));
	await new Promise((r) => setTimeout(r, 100));
	assert.equal(ended, false, "its own moves do not");
	const other = branches[2].conversation;
	await peer.tree.move({ from: other, at: await peer.branch(other).newest() });
	await until("the end", () => ended);
	assert.equal(terminal.blockedCalls(), 0, "no move asked a model for a summary");
});
test("another person makes a branch: a run and withdrawn messages there give a notice here", async () => {
	const editor = await attach({ ...roam, token: await roam.tokenOf("editor") });
	const three = (await peer.branch("1").history()).find((e) => text(messagesOf(e)[0] ?? { content: "" }) === "THREE");
	const key = await editor.tree.move({ from: "1", at: three.id });
	terminal.notices.length = 0;
	await send(key, "slow there");
	const activity = 'There is activity on another branch of this session: "slow there". Go to it with /tree.';
	await until("the notice of the run", () => terminal.notices.includes(activity));
	await until("the slow tool", () => views.get(key)?.docs["pi.live"]?.tools?.length);
	await send(key, "in the queue there");
	await peer.branch(key).abort();
	const withdrawn = /1 withdrawn messages of another branch: "in the queue there"/;
	await until("the notice of the text", () => terminal.notices.some((n) => withdrawn.test(n)));
	editor.close();
});
