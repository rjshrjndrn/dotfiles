// `!command` at the editor of a terminal: what never runs, and why.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { open } from "./live.mjs";
import { attach } from "../src/link.mjs";
import { requestsOf, TREE } from "./fixture.ts";
import { fork, openTerminal, select, until } from "./terminal.mjs";

const PART = fileURLToPath(new URL("../../ext/terminal/shell.ts", import.meta.url));
const EXT = fileURLToPath(new URL("../../ext/", import.meta.url));
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64");
const NOTHING = "There was no connection to Roam: an Enter or key in that time did nothing.";
/** What pi gets from Enter. */
function enter(s, text) {
	const got = [];
	s.editor.onSubmit = (own) => got.push(own);
	s.type("");
	s.editor.onSubmit(text);
	return { got, left: s.typed(), notice: s.notices.at(-1) };
}

test("!command: nothing to run, or a name after @: a notice, the text stays, and pi does not get it as a message", async (t) => {
	const s = await open(t, [], { extensions: [PART] });
	for (const text of ["!", "!!", " !  "]) assert.deepEqual(enter(s, text), { got: [], left: text, notice: "Not run: type a command after !." });
	assert.deepEqual(enter(s, "!ls @x").got, ["!ls @x"]); // plain words
});
test("!command with a name from the list after @, or with an image: a command cannot have it", async (t) => {
	const s = await open(t, [], { extensions: [PART], files: { "notes.txt": "x" }, signedIn: true });
	const refused = (text) => {
		const { got, left, notice } = enter(s, text);
		assert.deepEqual([got, left.trim(), notice], [[], text, "Not run: a command cannot have an image or a name from the list after @."]);
	};
	for (const key of "!cat @not") s.editor.handleInput(key);
	await until("the list", () => s.editor.isShowingAutocomplete());
	s.editor.handleInput("\t");
	refused("!cat @notes.txt");
	s.type("!file ");
	const path = join(tmpdir(), `pi-clipboard-${randomUUID()}.png`);
	writeFileSync(path, PNG);
	s.editor.insertTextAtCursor(path);
	refused("!file @image 1");
});
test("!command without its part: the notice tells the option", async (t) => {
	const s = await open(t, []);
	const { got, left, notice } = enter(s, "!ls");
	assert.deepEqual([got, left], [[], "!ls"]);
	assert.match(notice, /--extension .*ext\/terminal\/shell\.ts/);
});
test("!command: a message of another client that starts with ! comes into the editor only as a message", async (t) => {
	const s = await open(t, ["ONE", "TWO"], { extensions: [PART], plugins: [TREE] });
	await s.send("!echo X");
	const entry = await until("the message", () => s.sessionManager.getEntries().find(({ message }) => message?.role === "user"));
	await until("the end", () => !s.session.isStreaming && s.session.messages.length === 2);
	assert.match(s.session.getUserMessagesForForking()[0].text, /^message: \s*!echo X$/);
	const { editorText } = await s.session.navigateTree(entry.id);
	assert.match(editorText, /^message: \s*!echo X$/);
});
test("!command: an unconfirmed message that starts with ! stays a message: the first Enter does nothing, the next one sends it", async (t) => {
	const s = await open(t, ["ONE", "TWO"], { extensions: [PART] });
	s.proxy.down = false; // the answers do not come
	void s.session.prompt("!echo X");
	await until("the text on Roam", async () => (await s.onRoam()).length === 1);
	s.proxy.cut();
	await s.again();
	const text = "message: !echo X";
	assert.equal(s.typed(), text);
	s.type("");
	await s.enter(text);
	assert.match(s.notices.at(-1), /^Not sent: Roam did not confirm 1 messages/);
	assert.equal(s.typed(), text);
	s.type("");
	await s.enter(text);
	await until("the text on Roam", async () => (await s.onRoam()).length === 2);
});
test("!command: 1 at a time, on the branch after a move, and not after the end of its screen", async (t) => {
	const s = await open(t, []);
	const { agent } = s;
	const [ran, moved, end] = [[], Promise.withResolvers(), Promise.withResolvers()];
	const run = (id) => s.session.executeBash(id, undefined, { operations: { id, exec: (command) => (ran.push(command), end.promise) } });
	agent.moving = moved.promise;
	const first = run("one");
	await assert.rejects(run("two"), /Another command runs\. Press Esc to stop it\./);
	assert.deepEqual(ran, []);
	moved.resolve();
	await until("the start", () => ran.length > 0);
	await assert.rejects(run("two"), /Another command runs/);
	end.resolve({ output: "x\x1b[2J", exitCode: 0 });
	assert.equal((await first).output, "x");
	await run("three");
	assert.deepEqual(ran, ["one", "three"]);
	agent.end();
	await assert.rejects(run("four"));
	assert.equal(ran.length, 2);
});
test("!command: the live text has no control codes, also from a Roam that sends them", async (t) => {
	const s = await open(t, []);
	const seen = [];
	const exec = async (_command, _cwd, { onData }) => (onData("a\x1b]0;t\x07b"), { output: "ab", exitCode: 0 });
	await s.session.executeBash("x", (text) => seen.push(text), { operations: { id: "x", exec } });
	assert.deepEqual(seen, ["ab"]);
});
test("!command: without a run, an Esc just after its end is a usual Esc", async (t) => {
	const s = await open(t, []);
	await s.session.executeBash("x", undefined, { operations: { id: "x", exec: async () => ({ output: "", exitCode: 0 }) } });
	assert.equal(s.agent.stopsCommand(), false);
	assert.deepEqual(s.notices, []);
});
test("!command: after a lost connection, the new screen tells that its result is not known", async (t) => {
	const s = await open(t, [], { extensions: [PART], plugins: [EXT], files: { "a.txt": "a" } });
	const command = "echo START; sleep 20";
	const { operations } = await s.session.extensionRunner.emitUserBash({ type: "user_bash", command, excludeFromContext: false, cwd: "" });
	let live = "";
	const done = s.session.executeBash(command, (text) => (live += text), { operations }).catch((error) => error.message);
	await until("the start", () => live.includes("START"));
	s.proxy.cut();
	assert.match(await done, /not known/);
	await s.again();
	await until("the notice", () => s.notices.some((text) => /^!echo START; sleep 20: The result is not known, and pi-roam did not run it again/.test(text)));
	assert.equal(s.count(NOTHING), 0, "it did go out");
});
test("!command in a cut: it does not run, its text stays, and the new screen tells it with the words for each Enter", async (t) => {
	const s = await open(t, [], { extensions: [PART] });
	s.proxy.refuse = true;
	s.proxy.cut();
	await s.lost();
	assert.deepEqual(enter(s, "!ls"), { got: [], left: "!ls", notice: "No connection to Roam." });
	s.proxy.refuse = false;
	await s.again();
	assert.deepEqual([s.typed(), s.count(NOTHING), s.notices.filter((text) => text.startsWith("Not run"))], ["!ls", 1, []]);
});

/** A session with "first" -> ONE -> "second" -> TWO, and a select of ONE in /tree. pi's question gets `answer`. */
async function tree(t, answer, { one = "ONE", hang = false, ms = 0, ...options } = {}) {
	const s = await open(t, [one, "TWO", "THREE"], { plugins: [TREE], extensions: [PART], ...options });
	await until("the plugin", () => s.agent.hasTree);
	for (const text of ["first", "second"]) await s.session.prompt(text);
	s.roam.summary({ text: "S", hang, ms });
	s.user.choose = answer;
	s.events.length = 0;
	const at = s.sessionManager.getEntries().find(({ message }) => message?.role === "assistant").id;
	assert.equal((await select(s.session, at)).cancelled, false);
	await until("the question", () => s.lists.length === 1);
	if (hang) await until("the call", () => s.roam.summaries().length === 1);
	return s;
}
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const JUST = "The command ended just now, so this Esc did nothing.";
const CANCELLED = "No summary of the branch that you left: it was cancelled.";
/** A command that runs until its stop; `end` gives its result. */
async function long(s) {
	const { promise, reject } = Promise.withResolvers();
	let signal;
	const exec = (_command, _cwd, options) => ({ signal } = options).signal.addEventListener("abort", () => reject(new Error("stopped"))) ?? promise;
	const end = s.session.executeBash("x", undefined, { operations: { id: "x", exec } });
	await until("the start", () => signal);
	return { end };
}
test("Esc stops 1 thing: a command, then a compaction, then the run, then the summary of a branch", async (t) => {
	const s = await tree(t, () => "Summarize", { hang: true });
	const did = [];
	let task = "task";
	Object.defineProperty(s.agent, "compaction", { get: () => task });
	s.agent.cancelCompaction = async () => void did.push("compaction");
	s.editor.onEscape = () => did.push("run");
	const esc = async () => {
		s.editor.onEscape();
		await pause(300);
		return [...did.splice(0), ...s.notices.splice(0)];
	};
	await until("the call", () => s.agent.state.isStreaming === false && s.notices.some((text) => text.startsWith("Roam summarizes")));
	s.notices.length = 0;
	s.agent.state.isStreaming = true;
	const { end } = await long(s);
	assert.deepEqual([await esc(), (await end).cancelled], [[], true]);
	assert.deepEqual(await esc(), [JUST]);
	await pause(1000);
	assert.deepEqual(await esc(), ["compaction"]);
	task = undefined;
	assert.deepEqual(await esc(), ["run"]);
	s.agent.state.isStreaming = false;
	assert.deepEqual(await esc(), [CANCELLED]);
	assert.deepEqual(await esc(), ["run"], "pi's own Esc");
});
test("Esc just after the end of a !command does not cancel the summary of a branch", async (t) => {
	const s = await tree(t, () => "Summarize", { hang: true });
	const { end } = await long(s);
	s.editor.onEscape = () => {};
	s.editor.onEscape();
	await end;
	s.editor.onEscape();
	await pause(500);
	assert.deepEqual([s.count(JUST), s.count(CANCELLED)], [1, 0]);
	await pause(600);
	s.editor.onEscape();
	await until("the end", () => s.count(CANCELLED) === 1);
});
test("a summary of a branch and a !command of another terminal: 1 row each, live and after a new attach", async (t) => {
	const s = await tree(t, () => "Summarize", { plugins: [TREE, EXT], files: { "a.txt": "a" } });
	const context = () => s.sessionManager.buildSessionContext().messages.map(({ role }) => role);
	await until("the summary", () => context().includes("branchSummary"));
	const link = await attach(s.roam);
	const other = await openTerminal(link, [], [PART]);
	t.after(async () => (link.close(), await other.close()));
	const command = "echo X";
	const { operations } = await other.session.extensionRunner.emitUserBash({ type: "user_bash", command, excludeFromContext: false, cwd: "" });
	await other.session.executeBash(command, undefined, { operations });
	await until("the command", () => context().includes("bashExecution"));
	const rows = s.events.filter(({ type }) => ["message_start", "agent_start"].includes(type)).map(({ type, message }) => message?.customType ?? type);
	assert.deepEqual(rows, ["branch", "command"]);
	const all = ["user", "assistant", "branchSummary", "bashExecution"];
	assert.deepEqual([context(), s.session.isStreaming], [all, false]);
	s.proxy.cut();
	await s.again();
	assert.deepEqual(context(), all);
	assert.deepEqual(s.session.messages.map(({ role }) => role), all);
});
test("a !command during the call for a summary: its entry is a new message, so no summary comes", async (t) => {
	const s = await tree(t, () => "Summarize", { ms: 4000, plugins: [TREE, EXT], files: { "a.txt": "a" } });
	const { operations } = await s.session.extensionRunner.emitUserBash({ type: "user_bash", command: "echo X", excludeFromContext: false, cwd: "" });
	assert.equal((await s.session.executeBash("echo X", undefined, { operations })).output, "X\n");
	await until("the notice", () => s.count("No summary of the branch that you left: the branch has a new message.") === 1);
	assert.deepEqual(s.sessionManager.buildSessionContext().messages.map(({ role }) => role), ["user", "assistant", "bashExecution"]);
});
test("the question about a branch is open, or comes again after a cut: no !command and no grey text", async (t) => {
	const held = { now: false };
	const opened = ({ summary }) => {
		const { isServed } = summary;
		summary.isServed = () => (held.now ? undefined : isServed());
	};
	const s = await tree(t, () => new Promise(() => {}), { one: "ONE\n<next>run the tests</next>", opened });
	const isGrey = () => {
		s.type("");
		return s.editor.render(80).join("").includes("\x1b[2m");
	};
	const refused = { got: [], left: "!ls", notice: "Not run: first answer the question about the branch that you left." };
	assert.deepEqual([enter(s, "!ls"), isGrey()], [refused, false]);
	held.now = true;
	s.type("!ls");
	s.proxy.cut();
	await s.again();
	assert.equal(s.typed(), "!ls");
	assert.deepEqual([enter(s, "!ls"), isGrey()], [refused, false]);
	s.user.choose = () => "No summary";
	held.now = false;
	await until("the end of the question", () => s.lists.length === 2 && isGrey());
	assert.deepEqual(enter(s, "!ls").got, ["!ls"]);
});
test("the summary of a branch: the call has no rule for <next>, and there is no grey text after it", async (t) => {
	const s = await tree(t, () => "Summarize", { one: "ONE\n<next>run the tests</next>", plugins: [TREE, EXT] });
	await until("the summary", () => s.sessionManager.buildSessionContext().messages.at(-1).role === "branchSummary");
	const [{ system, text }] = s.roam.summaries();
	assert.match(requestsOf(s.roam).at(-1), /<next>/, "the agent has the rule");
	assert.doesNotMatch(system + text, /<next>/);
	const { data } = (await s.peer.history()).at(-1) ?? {};
	assert.equal(s.agent.next, undefined);
	assert.ok(!JSON.stringify(data ?? "").includes("<next>"));
});

/** A real command of the person that waits for the file `go`: [its end, what lets it go]. */
async function waits(t, s, words) {
	const go = join(tmpdir(), `roam-go-${randomUUID()}`);
	t.after(() => rmSync(go, { force: true }));
	const command = `echo ${words}; until [ -e ${go} ]; do sleep 0.05; done; echo END`;
	const { operations } = await s.session.extensionRunner.emitUserBash({ type: "user_bash", command, excludeFromContext: false, cwd: "" });
	let live = "";
	const end = s.session.executeBash(command, (text) => (live += text), { operations }).catch((error) => error.message);
	await until("the start", () => live);
	return { end, go: () => writeFileSync(go, "") };
}
const rolesOf = (s) => s.sessionManager.buildSessionContext().messages.map(({ role }) => role);
/** The commands of a branch that Roam has: [the output, a stop]. */
const shells = async (branch) => (await branch.history()).filter(({ kind }) => kind === "roamtui.ext.shell").map(({ data }) => [data.output, data.cancelled]);
test("!command in a compaction: an end in it and a start in it, each entry comes 1 time, and the model sees both", async (t) => {
	const s = await open(t, ["ONE", "TWO", "THREE", "FOUR"], { plugins: [EXT], extensions: [PART], compactMs: 4000 });
	for (const text of ["a", `long ${"y ".repeat(60000)}`, "b"]) await s.session.prompt(text);
	const early = await waits(t, s, "EARLY");
	const compacts = s.peer.branch(s.peer.main()).compact();
	await until("the compaction", () => s.agent.compaction !== undefined);
	early.go();
	await early.end;
	const late = await waits(t, s, "LATE");
	assert.ok(s.agent.compaction !== undefined);
	await compacts;
	await until("the end of the compaction", () => s.agent.compaction === undefined);
	late.go();
	await late.end;
	const kinds = (await s.peer.history()).map(({ kind }) => kind).filter((kind) => /compaction|shell/.test(kind));
	assert.deepEqual(kinds, ["roamtui.ext.shell", "pi.compaction", "roamtui.ext.shell"]);
	await until("the screen", () => rolesOf(s).at(-1) === "bashExecution");
	assert.equal(rolesOf(s).filter((role) => role === "bashExecution").length, 2);
	await s.session.prompt("next");
	const last = requestsOf(s.roam).at(-1);
	assert.deepEqual(["EARLY", "LATE"].map((word) => last.split(`Ran \`echo ${word}`).length - 1), [1, 1]);
});
test("!command during a move to another branch: its entry stays on the branch where it began", async (t) => {
	const s = await open(t, ["ONE", "TWO", "THREE"], { plugins: [TREE, EXT], extensions: [PART] });
	await until("the plugin", () => s.agent.hasTree);
	for (const text of ["first", "second"]) await s.session.prompt(text);
	const old = s.peer.main();
	s.user.choose = () => "No summary";
	const command = await waits(t, s, "BRANCH");
	const at = s.sessionManager.getEntries().find(({ message }) => message?.role === "assistant").id;
	assert.equal((await select(s.session, at)).cancelled, false);
	command.go();
	assert.equal((await command.end).output, "BRANCH\nEND\n");
	assert.notEqual(s.peer.main(), old);
	assert.deepEqual([await shells(s.peer.branch(old)), await shells(s.peer.branch(s.peer.main())), rolesOf(s)], [[["BRANCH\nEND\n", false]], [], ["user", "assistant"]]);
	await s.session.prompt("next");
	assert.ok(!requestsOf(s.roam).at(-1).includes("BRANCH"));
});
test("!command during /fork: it stops, the first session gets its entry, and the copy does not", async (t) => {
	const s = await open(t, ["ONE", "TWO", "THREE"], { plugins: [TREE, EXT], extensions: [PART] });
	await until("the fork", () => s.live.link.hasFork());
	for (const text of ["first", "second"]) await s.session.prompt(text);
	const command = await waits(t, s, "FORK");
	assert.equal((await fork(s, s.session.getUserMessagesForForking().at(-1).entryId)).cancelled, false);
	assert.equal((await command.end).cancelled, true);
	command.go();
	await until("the entry", async () => (await shells(s.peer)).length > 0);
	assert.deepEqual([await shells(s.peer), rolesOf(s)], [[["FORK\n", true]], ["user", "assistant"]]);
});
