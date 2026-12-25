import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { RUNTIME, SESSION, STATICS } from "../src/deny.mjs";
import { attach } from "../src/link.mjs";
import { messagesOf } from "../src/mirror.mjs";
import { slowTool, startRoam } from "./fixture.ts";
import { openTerminal, said, select, until } from "./terminal.mjs";

let roam, link, peer, terminal, session;
let returned = [];
let view;
const roamSaid = async () => said((await peer.history()).flatMap(messagesOf));
const shown = () => terminal.sessionManager.getEntries().map((e) => e.message);
const texts = () => shown().map((m) => m.content.map((c) => c.text ?? c.name).join(""));
const idle = () => until("the terminal is idle", () => !session.isStreaming);
const inRun = () => until("the slow tool runs", () => view.docs["pi.live"]?.tools?.length && session.isStreaming);
const refusing = (why) => {
	const submit = async () => Promise.reject(new Error(why));
	return { ...link, branch: (key) => ({ ...link.branch(key), submit }) };
};
const inbox = () => view.docs["pi.inbox"]?.items.length ?? 0;

before(async () => {
	// The tests below run in order, and each prompt takes the next answer.
	roam = await startRoam(["ONE", "TWO", "THREE", "FOUR", slowTool, "SIX", slowTool, slowTool]);
	peer = await attach(roam);
	await peer.onReturned((items) => (returned = items));
	await peer.onView((v) => (view = v));
	await peer.submit("before the attach", "followUp", crypto.randomUUID());
	await until("ONE", async () => (await peer.history()).some((e) => JSON.stringify(e.model ?? "").includes("ONE")));
	link = await attach(roam);
	terminal = await openTerminal(link);
	session = terminal.session;
});
after(async () => {
	await terminal?.close();
	for (const one of [link, peer]) one?.close();
	await roam?.close();
});

test("attach: a wrong token or session is an error, not a wait for all time", async () => {
	await assert.rejects(attach({ ...roam, token: "wrong" }), /Roam closed the connection/);
	await assert.rejects(attach({ ...roam, session: roam.session.replace(/.$/, "x"), timeout: 1500 }), /did not open the session/);
});
test("attach: ws: is only for this machine, because it sends the token in clear", async () => {
	for (const host of ["example.com", "192.168.1.5", "127.0.0.1.example.com", "localhost.example.com", "[::2]", "0.0.0.0"])
		await assert.rejects(attach({ ...roam, url: `ws://${host}/chord`, timeout: 1 }), /Use wss:\/\//, host);
	await assert.rejects(attach({ ...roam, url: "http://example.com", timeout: 1 }), /Use wss:\/\//);
	const port = new URL(roam.url).port;
	for (const url of ["ws://localhost:1", "ws://127.8.9.1:1", "ws://[::1]:1", "wss://127.0.0.1:1"])
		await assert.rejects(attach({ ...roam, url }), /Roam closed the connection/, url);
	(await attach({ ...roam, url: `ws://localhost:${port}/chord` })).close();
	await assert.rejects(attach({ ...roam, url: "example.com" }), /--url/);
});
test("attach: the conversation from before is there", () => {
	assert.deepEqual(texts(), ["before the attach", "ONE"]);
	assert.equal(session.isStreaming, false);
});
test("prompt: it goes to Roam and its answer comes back; 2 equal prompts are 2 entries", async () => {
	await session.prompt("same");
	assert.equal(session.isStreaming, false);
	await session.prompt("same");
	assert.deepEqual(texts(), ["before the attach", "ONE", "same", "TWO", "same", "THREE"]);
	assert.deepEqual(await roamSaid(), ["before the attach", "same", "same"]);
	assert.equal(terminal.events.filter((e) => e.type === "agent_end").length, 2);
});
test("another client: its message and its run show here", async () => {
	await peer.submit("from the web page", "followUp", crypto.randomUUID());
	await until("FOUR", () => texts().includes("FOUR"));
	await idle();
	assert.deepEqual(texts().slice(-2), ["from the web page", "FOUR"]);
	assert.equal(terminal.events.filter((e) => e.type === "agent_start").length, 3);
});
test("refused members change nothing, in a run too", async () => {
	void session.prompt("slow 1");
	await inRun();
	await session.prompt("steered", { streamingBehavior: "steer" });
	await session.prompt("queued", { streamingBehavior: "followUp" });
	await until("2 inbox items", () => inbox() === 2);
	assert.deepEqual([session.getSteeringMessages(), session.getFollowUpMessages()], [["steered"], ["queued"]]);
	const before = [await peer.newest(), shown().length, session.model, session.sessionName];
	const owners = [[session, SESSION], [terminal.runtime, RUNTIME], [SessionManager, STATICS]];
	for (const [owner, table] of owners)
		for (const [name, rule] of Object.entries(table).filter(([, r]) => typeof r === "object")) {
			terminal.notices.length = 0;
			await owner[name]("x", {});
			assert.deepEqual(terminal.notices, [rule.text], name);
		}
	assert.deepEqual([await peer.newest(), shown().length, session.model, session.sessionName], before);
	assert.equal(inbox(), 2);
});
test("tree without the plugin: a select in a run changes nothing, and the run continues", async () => {
	terminal.notices.length = 0;
	const id = terminal.sessionManager.getEntries()[0].id;
	assert.deepEqual(await select(session, id), { cancelled: true });
	assert.deepEqual(terminal.notices, ["This Roam server has no tree plugin."]);
	await new Promise((r) => setTimeout(r, 300));
	assert.ok(view.docs["pi.live"]?.run && session.isStreaming);
	assert.equal(inbox(), 2);
});
test("Esc with 2 queued messages: Roam stops and keeps them, the editor gets nothing", async () => {
	terminal.notices.length = 0;
	// The calls of pi's Esc handler, in its order.
	assert.deepEqual(session.clearQueue(), { steering: [], followUp: [] });
	await session.abort();
	assert.equal(session.isStreaming, false);
	await until("returned", () => returned.length === 2);
	assert.equal(view.docs["pi.live"]?.run, undefined);
	assert.deepEqual([session.getSteeringMessages(), session.getFollowUpMessages()], [[], []]);
	const notice = "Roam holds 2 withdrawn messages. Take them back on the web page.";
	await until("the notice", () => terminal.notices.includes(notice));
	await session.prompt("after the stop");
	assert.deepEqual((await roamSaid()).slice(-2), ["slow 1", "after the stop"]);
	assert.equal(texts().at(-1), "SIX");
	assert.equal(returned.length, 2);
});
test("quit in a run leaves the run on Roam", async () => {
	await peer.submit("slow 2", "followUp", crypto.randomUUID());
	await inRun();
	await terminal.close();
	await new Promise((r) => setTimeout(r, 300));
	assert.ok(view.docs["pi.live"]?.run);
	terminal = undefined;
});
test("attach in a run: the tool that waits gets its end, and a prompt steers", async () => {
	terminal = await openTerminal(link);
	session = terminal.session;
	await inRun();
	const had = (type) => terminal.events.some((e) => e.type === type);
	await until("the tool row", () => had("tool_execution_start"));
	await session.prompt("typed at the start");
	await until("the inbox", () => inbox() === 1);
	await session.abort();
	assert.ok(had("tool_execution_end"));
	assert.equal(session.isStreaming, false);
});
const NOT_CONFIRMED =
	"The message is in the editor again. Look in the session before you send it again. Roam did not confirm it: no";
test("an error of a submit on an open link: the text is in the editor, before the draft, and the run ends", async () => {
	const broken = await openTerminal(refusing("no"));
	broken.type("a new draft");
	await broken.session.prompt("my words");
	const notices = broken.notices.filter((text) => !text.startsWith("Roam holds")); // of an earlier test
	assert.deepEqual([notices, broken.session.isStreaming], [[NOT_CONFIRMED], false]);
	// An external editor hides the screen: at its end, pi sets its text in place of the old one.
	assert.deepEqual(broken.unsent(), ["my words"]);
	broken.type("a draft from outside");
	assert.equal(broken.typed(), "my words\n\na draft from outside");
	assert.deepEqual([broken.typed(), broken.unsent()], ["my words\n\na draft from outside", []]);
	await broken.close();
});
test("the same error in a run: a message that steers and one that waits come back too", async () => {
	const broken = await openTerminal(refusing("no"));
	void peer.submit("slow 3", "followUp", crypto.randomUUID());
	await until("the run", () => broken.session.isStreaming);
	const [steer, followUp] = ["steer", "followUp"].map((streamingBehavior) => ({ streamingBehavior }));
	await Promise.all([broken.session.prompt("steers", steer), broken.session.prompt("waits", followUp)]);
	await until("the notices", () => broken.notices.filter((text) => text === NOT_CONFIRMED).length === 2);
	assert.equal(broken.typed(), "steers\n\nwaits");
	await peer.abort();
	await broken.close();
});
test("socket loss: each text without an answer is kept for the last print", async () => {
	let isOpen = true;
	const submit = async () => {
		isOpen = false;
		throw new Error("the link closed");
	};
	const lost = await openTerminal({ ...link, isOpen: () => isOpen, branch: (key) => ({ ...link.branch(key), submit }) });
	await lost.session.prompt("my words");
	assert.deepEqual([lost.unsent(), lost.typed()], [["my words"], ""]);
	assert.ok(!lost.notices.includes(NOT_CONFIRMED));
	await lost.close();
	const dead = await attach(roam);
	dead.close();
	await dead.closed;
	assert.equal(dead.isOpen(), false);
});
