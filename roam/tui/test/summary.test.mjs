// "Summarize branch?" after /tree, on the real server with the plugin. ../../tree/model/Summary.tla has the rules.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { attach } from "../src/link.mjs";
import { REAL_IDLE, requestsOf, TREE, treeCopy } from "./fixture.ts";
import { open as openLive } from "./live.mjs";
import { openTerminal, select, until } from "./terminal.mjs";

const GOES = "Roam summarizes the branch that you left. It does not come if you send a message first. Esc cancels it.";
const none = (why) => `No summary of the branch that you left: ${why}.`;
const QUESTION = { title: "Summarize branch?", options: ["No summary", "Summarize", "Summarize with custom prompt"] };
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** A terminal with "first" -> ONE -> "second" -> TWO. `go()`: a select of ONE in /tree; the user answers `answer`. */
async function open(t, { plugin = TREE, script = ["ONE", "TWO", "THREE"], ...options } = {}) {
	const s = await openLive(t, script, { plugins: [plugin], ...options });
	await until("the plugin", () => s.agent.hasTree);
	for (const text of ["first", "second"]) await s.session.prompt(text);
	const idOf = (words) => s.sessionManager.getEntries().find((e) => JSON.stringify(e.message?.content ?? "").includes(words)).id;
	Object.assign(s, {
		answer: "Summarize",
		go: async (words = '"ONE"') => assert.equal((await select(s.session, idOf(words))).cancelled, false),
		asked: (n = 1) => until("the question", () => s.lists.filter(({ title }) => title === QUESTION.title).length === n),
		calls: (n = 1) => until("the call", () => s.roam.summaries().length === n),
		summaries: () => s.sessionManager.buildSessionContext().messages.filter(({ role }) => role === "branchSummary"),
		comes: () => until("the summary", () => s.summaries().length === 1),
	});
	s.user.choose = () => s.answer;
	s.notices.length = s.events.length = 0;
	return s;
}

test("yes: pi's question after the move, 1 summary on the screen, and its cost in the footer", async (t) => {
	const s = await open(t);
	s.roam.summary({ text: "TWO things" });
	await s.go();
	await s.comes();
	assert.deepEqual(s.lists, [QUESTION]);
	assert.match(s.summaries()[0].summary, /^The user explored a different conversation branch.*TWO things$/s);
	const drawn = s.events.filter(({ type }) => type === "message_start" || type === "agent_start");
	assert.deepEqual(drawn.map(({ message }) => [message?.role, message?.customType, message?.display]), [["custom", "branch", true]]);
	const lines = s.session.extensionRunner.getMessageRenderer("branch")(drawn[0].message, { expanded: true }, undefined).render(80).join("\n");
	assert.match(lines, /\[branch\].*Branch Summary.*TWO things/s);
	const { usage } = s.sessionManager.getEntries().find(({ type }) => type === "branch_summary");
	assert.ok(usage.input > 0);
	assert.deepEqual([s.notices, s.session.isStreaming], [[GOES], false]);
	await s.session.prompt("go on");
	assert.match(requestsOf(s.roam).at(-1), /TWO things.*go on/);
});
test("no and Esc: no call and no notice", async (t) => {
	const s = await open(t);
	for (const [n, answer] of ["No summary", undefined].entries()) {
		s.answer = answer;
		await s.go();
		await s.asked(2 * n + 1);
		s.answer = undefined;
		await s.go('"TWO"');
		await s.asked(2 * n + 2);
	}
	await pause(300);
	assert.deepEqual([s.roam.summaries(), s.notices], [[], []]);
});
test("an own prompt; Esc in it goes back to the question", async (t) => {
	const s = await open(t);
	const texts = [(box) => void box.handleInput("not this"), () => "only the names"];
	s.answer = "Summarize with custom prompt";
	s.user.write = (box) => texts.shift()(box);
	await s.go();
	await s.comes();
	const box = { title: "Custom summarization instructions" };
	assert.deepEqual(s.lists, [QUESTION, box, QUESTION, box]);
	assert.match(s.roam.summaries()[0].text, /Additional focus: only the names$/);
});
const never = () => new Promise(() => {});
const FIRST = "Not sent: first answer the question about the branch that you left.";
/** The question is open, and the connection is lost for the time of `during`. */
async function cut(s, during = () => {}, n = 1) {
	s.proxy.refuse = true;
	s.proxy.cut();
	await s.lost(n);
	await during();
	s.proxy.refuse = false;
	await s.again(n);
}
test("a cut in the question: it comes again, and an Enter for it never sends the text in the editor", async (t) => {
	const seen = { hold: false };
	const opened = ({ summary }) => {
		const { isServed } = summary;
		summary.isServed = () => (seen.hold ? undefined : isServed());
	};
	const s = await open(t, { opened });
	s.user.choose = never;
	await s.go('"second"');
	await s.asked();
	seen.hold = true;
	s.type("second");
	for (const n of [1, 2]) await cut(s, undefined, n);
	s.type(""); // as pi at an Enter
	await s.session.prompt("second");
	assert.deepEqual([s.typed(), s.count(FIRST), s.lists.length], ["second", 1, 1]);
	s.user.choose = () => "No summary";
	seen.hold = false;
	await s.asked(2);
	await pause(300);
	const onRoam = () => s.saidIn(s.roam.session);
	assert.deepEqual([await onRoam(), s.lists, s.roam.summaries()], [["first"], [QUESTION, QUESTION], []]);
	await s.session.prompt("second");
	assert.deepEqual(await onRoam(), ["first", "second"]);
});
test("a cut in the own prompt: its text stays in the box", async (t) => {
	const s = await open(t);
	const answers = [(box) => void box.handleInput("only ") ?? never(), () => "names"];
	s.answer = "Summarize with custom prompt";
	s.user.write = (box) => answers.shift()(box);
	await s.go();
	await until("the box", () => s.lists.length === 2);
	await cut(s);
	await s.comes();
	const box = { title: "Custom summarization instructions" };
	assert.deepEqual(s.lists, [QUESTION, box, box]);
	assert.match(s.roam.summaries()[0].text, /Additional focus: only names$/);
});
/** Only this terminal is there, as for most people. `idleMs`: Roam stops the session this long after the cut. */
const BOX = { title: "Custom summarization instructions" };
const FORGOT = none("Roam does not know the question now. Go back to that branch in /tree, then select this one again");
test("only this terminal, a cut in the question: it comes again, and it gives a summary", async (t) => {
	const s = await open(t, { alone: true, idleMs: REAL_IDLE });
	const answers = [never, () => "Summarize"];
	s.user.choose = () => answers.shift()();
	await s.go();
	await s.asked();
	await cut(s, () => pause(1500));
	await s.comes();
	assert.deepEqual([s.lists, s.roam.summaries().length, s.count(FORGOT)], [[QUESTION, QUESTION], 1, 0]);
});
test("only this terminal, a cut in the own prompt: its text gives a summary", async (t) => {
	const s = await open(t, { alone: true, idleMs: REAL_IDLE });
	const answers = [(box) => void box.handleInput("only ") ?? never(), () => "names"];
	s.answer = "Summarize with custom prompt";
	s.user.write = (box) => answers.shift()(box);
	await s.go();
	await until("the box", () => s.lists.length === 2);
	await cut(s, () => pause(1500));
	await s.comes();
	assert.deepEqual(s.lists, [QUESTION, BOX, BOX]);
	assert.match(s.roam.summaries()[0].text, /Additional focus: only names$/);
});
test("only this terminal, a cut in the call: the summary comes, with 1 call", async (t) => {
	const s = await open(t, { alone: true });
	s.roam.summary({ ms: 3000 });
	await s.go();
	await s.calls();
	await cut(s, () => pause(1500));
	await s.comes();
	assert.deepEqual([s.roam.summaries().length, s.notices.filter((text) => text.startsWith("No summary"))], [1, []]);
});
test("Roam stopped the session in the cut: 1 notice, no question, and the way in the notice gives a summary", async (t) => {
	const s = await open(t, { alone: true });
	s.user.choose = never;
	await s.go();
	await s.asked();
	await cut(s, () => pause(1500));
	await until("the notice", () => s.count(FORGOT) === 1);
	await pause(300);
	assert.deepEqual([s.lists, s.roam.summaries(), s.count(FORGOT)], [[QUESTION], [], 1]);
	s.user.choose = () => s.answer;
	await again(s, "Summarize");
	await s.comes();
	assert.equal(s.roam.summaries().length, 1);
});
/** The way in the notice: back to the branch that was left, then the same select. After an attach, its entries come late. */
async function again(s, answer) {
	await until("the tree", () => JSON.stringify(s.sessionManager.getEntries()).includes('"TWO"'));
	s.answer = "No summary";
	await s.go('"TWO"');
	s.answer = answer;
	await s.go();
}
/** The next question: its text box has the text of the one before. */
async function boxAgain(s, more, whole) {
	s.user.write = () => more;
	await again(s, "Summarize with custom prompt");
	await s.comes();
	assert.ok(s.roam.summaries().at(-1).text.endsWith(`Additional focus: ${whole}`));
	// A summary came, so the text is gone.
	await again(s, "Summarize with custom prompt");
	await s.calls(2);
	assert.ok(s.roam.summaries()[1].text.endsWith(`Additional focus: ${more}`));
}
for (const [when, write] of [
	["typed", (box) => void box.handleInput("only ") ?? never()],
	["sent in the cut", (_box, sent) => sent.promise],
])
	test(`Roam stopped the session in the cut: an own prompt, ${when}, is in the next box`, async (t) => {
		const s = await open(t, { alone: true });
		const sent = Promise.withResolvers();
		s.answer = "Summarize with custom prompt";
		s.user.write = (box) => write(box, sent);
		await s.go();
		await until("the box", () => s.lists.length === 2);
		await cut(s, async () => {
			sent.resolve("only ");
			await pause(1500);
		});
		await until("the notice", () => s.count(FORGOT) === 1);
		await boxAgain(s, "names", when === "typed" ? "only names" : "onlynames");
	});
test("no call was made: the own prompt is in the next box", async (t) => {
	const s = await open(t);
	const { start } = s.live.link.summary;
	s.live.link.summary.start = async () => Promise.reject(new Error("lost"));
	s.answer = "Summarize with custom prompt";
	s.user.write = () => "only";
	await s.go();
	await until("the notice", () => s.notices.length === 2);
	s.live.link.summary.start = start;
	await boxAgain(s, "names", "onlynames");
});
test("an error in the question: 1 notice, and the session can change again", async (t) => {
	const s = await open(t);
	s.user.choose = () => {
		throw new Error("no screen");
	};
	await s.go();
	await until("the notice", () => s.count(none("no screen")) === 1);
	await s.enter("/new");
	assert.notEqual(s.at(), s.roam.session);
});
for (const [answer, calls] of [["Summarize", 1], ["No summary", 0]])
	test(`"${answer}" in the cut counts: no second question`, async (t) => {
		const s = await open(t);
		const { promise, resolve } = Promise.withResolvers();
		s.user.choose = () => promise;
		await s.go();
		await s.asked();
		await cut(s, () => resolve(answer));
		if (calls) await s.comes();
		else await pause(500);
		assert.deepEqual([s.lists, s.roam.summaries().length, s.count(GOES)], [[QUESTION], calls, calls]);
		await s.session.prompt("go on");
		assert.deepEqual(s.shown(), ["first", "go on"]);
	});
test("another client moves the session in the cut: 1 notice, and no question", async (t) => {
	const s = await open(t);
	s.user.choose = never;
	const at = await s.peer.newest();
	await s.go();
	await s.asked();
	await cut(s, async () => {
		const key = await s.peer.tree.move({ from: "1", at });
		await until("the move", () => s.peer.main() === key);
	});
	await until("the notice", () => s.count(none("the session moved again")) === 1);
	await s.session.prompt("go on");
	assert.deepEqual([s.shown(), s.lists], [["first", "second", "go on"], [QUESTION]]);
});
test("the plugin is gone after the cut: 1 notice, and no question", async (t) => {
	const seen = { gone: false };
	const opened = ({ summary }) => seen.gone && (summary.isServed = () => false);
	const s = await open(t, { opened });
	s.user.choose = never;
	await s.go();
	await s.asked();
	seen.gone = true;
	await cut(s);
	await until("the notice", () => s.count(none("this Roam server has no plugin for it now")) === 1);
	await s.session.prompt("go on");
	assert.deepEqual([s.shown(), s.lists], [["first", "go on"], [QUESTION]]);
});
test("no change of the session while the question has no answer", async (t) => {
	const s = await open(t);
	s.user.choose = never;
	await s.go();
	await s.asked();
	await s.enter("/new");
	assert.deepEqual([s.notices, s.at()], [["First answer the question about the branch that you left."], s.roam.session]);
});
test("an own prompt that is too long: Roam's reason, and the text comes back", async (t) => {
	const s = await open(t);
	const answers = ["x".repeat(20_001), undefined];
	s.answer = "Summarize with custom prompt";
	s.user.write = (box) => {
		if (answers.length === 1) box.handleInput("\x7f"); // deletes 1 character
		return answers.shift() ?? "";
	};
	await s.go();
	await s.comes();
	const box = { title: "Custom summarization instructions" };
	assert.deepEqual(s.lists, [QUESTION, box, box]);
	assert.deepEqual([s.notices.length, s.notices[0], s.notices[2]], [3, GOES, GOES]);
	assert.match(s.notices[1], /^No summary of the branch that you left: .*20,?000/);
	assert.match(s.roam.summaries()[0].text, /Additional focus: x{20000}$/);
});
test("a move that fails: no question", async (t) => {
	const s = await open(t);
	s.live.link.summary.move = async () => Promise.reject(new Error("no"));
	await select(s.session, s.sessionManager.getEntries()[1].id);
	await pause(300);
	assert.deepEqual([s.notices, s.lists], [["Roam did not move the session: no"], []]);
});
test("the end of an older call: Esc still cancels the newer one", async (t) => {
	const s = await open(t);
	s.roam.summary({ ms: 1500 });
	await s.go();
	await s.calls();
	s.roam.summary({ hang: true });
	await s.go('"first"');
	await s.calls(2);
	await until("the notice", () => s.notices.includes(none("the session moved again")));
	s.editor.onEscape = () => {};
	s.editor.onEscape();
	await until("the notice", () => s.notices.includes(none("it was cancelled")));
});
test("Esc in a compaction and a call: it is for the compaction", async (t) => {
	const s = await open(t);
	const cancelled = [];
	s.roam.summary({ hang: true });
	await s.go();
	await s.calls();
	Object.defineProperty(s.agent, "compaction", { value: "task" });
	s.agent.cancelCompaction = async (task) => cancelled.push(task);
	s.editor.onEscape = () => {};
	s.editor.onEscape();
	await pause(500);
	assert.deepEqual([cancelled, s.notices], [["task"], [GOES]]);
});
test("a prompt in the call goes at once, and the summary does not come", async (t) => {
	const s = await open(t);
	s.roam.summary({ ms: 3000 });
	await s.go();
	await s.calls();
	await s.session.prompt("during");
	assert.deepEqual([s.shown(), s.notices], [["first", "during"], [GOES]]);
	await until("the notice", () => s.notices.length === 2);
	assert.equal(s.notices[1], none("the branch has a new message"));
	assert.equal(s.summaries().length, 0);
});
test("a call that fails: 1 notice with the reason, clean", async (t) => {
	const s = await open(t);
	s.roam.summary({ error: "the key\x1b[2J is\nnot good" });
	await s.go();
	await until("the notice", () => s.notices.length === 2);
	assert.deepEqual(s.notices, [GOES, none("the key is not good")]);
});
test("Esc cancels the call; in a run, it is pi's own Esc", async (t) => {
	const s = await open(t);
	let own = 0;
	s.editor.onEscape = () => own++;
	const esc = () => s.editor.onEscape();
	s.roam.summary({ hang: true });
	esc();
	assert.equal(own, 1, "no call: pi's own");
	await s.go();
	await s.calls();
	s.agent.state.isStreaming = true;
	esc();
	s.agent.state.isStreaming = false;
	assert.equal(own, 2, "in a run");
	esc();
	await until("the notice", () => s.notices.length === 2);
	assert.deepEqual([own, s.notices[1]], [2, none("it was cancelled")]);
	esc();
	assert.equal(own, 3, "after the end");
});
test("a second /tree in the call: 1 notice for the first question, and the second one gets its summary", async (t) => {
	const s = await open(t);
	s.roam.summary({ ms: 1500 });
	await s.go();
	await s.calls();
	s.answer = "No summary";
	await s.go('"TWO"');
	await until("the notice", () => s.notices.includes(none("the session moved again")));
	s.answer = "Summarize";
	await s.go();
	await s.comes();
	await pause(300);
	assert.deepEqual(s.notices, [GOES, none("the session moved again"), GOES]);
});
test("the connection is lost in the call: the summary comes after the attach, with 1 call", async (t) => {
	const s = await open(t);
	s.roam.summary({ ms: 1500 });
	await s.go();
	await s.calls();
	s.proxy.cut();
	await s.again();
	await s.comes();
	await pause(300);
	assert.equal(s.roam.summaries().length, 1);
	assert.deepEqual(s.notices.filter((text) => text.startsWith("No summary")), []);
});
test("the connection is lost, and the call fails in that time: 1 notice after the attach", async (t) => {
	const limit = 8000;
	const s = await open(t, { limit });
	s.roam.summary({ ms: 500, error: "no key" });
	await s.go();
	await s.calls();
	s.proxy.refuse = true;
	s.proxy.cut();
	await s.lost();
	await pause(limit + 500);
	assert.equal(s.count(none("no key")), 0);
	s.proxy.refuse = false;
	await s.again();
	await until("the notice", () => s.count(none("no key")) === 1);
	assert.equal(s.notices.at(-1), none("no key"));
});
test("the connection is lost before the request: Roam closes the question", async (t) => {
	const s = await open(t);
	s.live.link.summary.start = () => Promise.reject(new Error("lost"));
	await s.go();
	await until("the notice", () => s.notices.length === 2);
	assert.deepEqual([s.notices[1], s.roam.summaries().length], [none("Roam has no result of the call"), 0]);
});
test("the worker stops in the call: 1 notice, and no summary comes later", async (t) => {
	const s = await open(t);
	s.roam.summary({ ms: 1000 });
	await s.go();
	await s.calls();
	process.kill(s.roam.summaries()[0].pid, "SIGKILL");
	const why = none("Roam has no result of the call");
	await until("the notice", () => s.count(why) === 1, 30_000);
	await pause(1500);
	assert.deepEqual([s.count(why), s.summaries().length, s.roam.summaries().length], [1, 0, 1]);
});
test("no answer in the limit: the result is unknown", async (t) => {
	const s = await open(t, { limit: 3000 });
	s.live.link.summary.start = () => new Promise(() => {});
	await s.go();
	await until("the notice", () => s.notices.length === 2);
	assert.equal(s.notices[1], "Result of the summary unknown: Roam gave no answer in 3 s. It can still come.");
});
test("/new in the call: the new session gets no notice of its end, and the old one gets it at the return", async (t) => {
	const s = await open(t);
	s.roam.summary({ ms: 8000, error: "no key" });
	await s.go();
	await s.calls();
	await s.enter("/new");
	assert.equal(s.at() === s.roam.session, false);
	assert.equal(s.count("The summary of the branch goes on in the old session."), 1);
	const seen = { esc: 0, asked: 0 };
	s.editor.onEscape = () => seen.esc++;
	s.live.link.summary.ended = async () => seen.asked++;
	s.editor.onEscape();
	await pause(9000);
	assert.equal(s.count(none("no key")), 0);
	assert.deepEqual(seen, { esc: 1, asked: 0 }, "Esc is pi's own here, and nobody asks this session for the id");
	await s.enter("/resume Demo");
	await until("the notice", () => s.count(none("no key")) === 1);
	assert.equal(s.at(), s.roam.session);
});
test("a server with an older plugin: no question, and /tree works", async (t) => {
	const old = treeCopy(t);
	const file = join(old, "contract.ts");
	const code = readFileSync(file, "utf8");
	assert.match(code, /remote\("summary"/);
	writeFileSync(file, code.replace('remote("summary"', 'remote("other"'));
	const s = await open(t, { plugin: old });
	await s.go();
	await pause(300);
	assert.deepEqual([s.shown(), s.lists, s.notices], [["first"], [], []]);
});
test("a move of an extension has no question", async (t) => {
	const s = await open(t);
	const { id } = s.sessionManager.getEntries()[1];
	assert.equal((await s.session.navigateTree(id)).cancelled, false);
	await pause(300);
	assert.deepEqual([s.shown(), s.lists], [["first"], []]);
});
test("other clients: one that is there sees the summary come, and one that comes later has it", async (t) => {
	const s = await open(t);
	s.roam.summary({ ms: 3000 });
	await s.go();
	await s.calls();
	const roles = (o) => o.sessionManager.buildSessionContext().messages.map(({ role }) => role);
	const with3 = ["user", "assistant", "branchSummary"];
	for (const role of ["viewer", "editor"]) {
		const link = await attach({ ...s.roam, token: await s.roam.tokenOf(role) });
		const other = await openTerminal(link);
		if (role === "viewer") {
			assert.deepEqual(roles(other), with3.slice(0, 2));
			await s.comes();
			await until("the summary", () => roles(other).length === 3);
		}
		assert.deepEqual([roles(other), other.lists, other.notices], [with3, [], []]);
		await other.close();
		link.close();
	}
});
