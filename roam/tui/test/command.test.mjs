// `!command` at the editor of a terminal: what never runs, and why.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { open } from "./live.mjs";
import { TREE } from "./fixture.ts";
import { until } from "./terminal.mjs";

const PART = fileURLToPath(new URL("../../ext/terminal/shell.ts", import.meta.url));
const EXT = fileURLToPath(new URL("../../ext/", import.meta.url));
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64");
const NOTHING = "There was no connection to Roam: the last Enter or key did nothing.";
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
