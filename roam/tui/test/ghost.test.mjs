// The grey next message (`prediction`): when it shows, and which keys take it or end it.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { slowTool } from "./fixture.ts";
import { RoamEditor } from "../src/deny.mjs";
import { open } from "./live.mjs";
import { openTerminal, SCREEN, until } from "./terminal.mjs";

const [TAB, RIGHT, ESC, ENTER, DELETE] = ["\t", "\x1b[C", "\x1b", "\r", "\x7f"];
/** 1 draw. The first letter of the grey text is under the cursor, so it is not grey. */
function shows(editor, text) {
	const lines = editor.render(80).join("");
	return lines.includes("\x1b[2m") && lines.replace(/\x1b\[[\d;]*m|\x1b_[^\x07]*\x07/g, "").includes(text);
}

function make() {
	const offer = { now: "run the tests" };
	const [back, sent] = [[], []];
	const editor = new RoamEditor(...SCREEN, { notice() {}, back, held: { count: 0, set() {} }, shut() {}, typed: (text) => sent.push(text), does: {}, paste() {}, next: () => offer.now });
	editor.onSubmit = () => {};
	return { editor, offer, back, sent, keys: (...all) => all.forEach((key) => editor.handleInput(key)) };
}

test("ghost: Tab and Right put it in the editor; they do not send it", () => {
	for (const key of [TAB, RIGHT]) {
		const { editor, keys, sent } = make();
		assert.ok(shows(editor, "run the tests"));
		assert.equal(editor.getText(), "");
		keys(key);
		assert.deepEqual([editor.getText(), sent], ["run the tests", []]);
		assert.ok(!editor.render(80).join("").includes("\x1b[2m"));
		keys(ENTER);
		assert.deepEqual([editor.getText(), sent], ["", ["run the tests"]]);
	}
});
test("ghost: as in the user's pi, the keys and what is grey after them", () => {
	const all = "run the tests";
	const [LEFT, END] = ["\x1b[D", "\x05"];
	for (const [pressed, text, grey] of [
		[["r"], "r", "un the tests"], // the letters match
		[["r", "u", "n", " "], "run ", "the tests"],
		[["x"], "x", undefined], // no match
		[["r", "x"], "rx", undefined],
		[["R"], "R", undefined],
		[["x", DELETE], "", all], // a delete back
		[["r", "x", DELETE], "r", "un the tests"],
		[["r", "u", LEFT], "ru", undefined], // the cursor is not at the end
		[["r", "u", LEFT, END], "ru", "n the tests"],
		[[ESC], "", all],
	]) {
		const { editor, keys, sent } = make();
		keys(...pressed);
		const name = JSON.stringify(pressed);
		assert.deepEqual([editor.getText(), sent], [text, []], name);
		assert.equal(grey ? shows(editor, text + grey) : editor.render(80).join("").includes("\x1b[2m"), grey !== undefined, name);
		if (pressed.at(-1) !== LEFT) keys(TAB);
		if (grey) assert.equal(editor.getText(), all, name);
	}
});
test("ghost: Enter sends only the typed text", () => {
	const { editor, keys, sent } = make();
	keys(ENTER);
	assert.deepEqual([editor.getText(), sent], ["", []]);
	keys("r", "u", "n");
	assert.ok(shows(editor, "run the tests"));
	keys(ENTER);
	assert.deepEqual([editor.getText(), sent], ["", ["run"]]);
});
test("ghost: not while a text waits to come back", () => {
	const { editor, back, keys } = make();
	back.push("a text that comes back");
	keys(RIGHT);
	assert.equal(editor.getText(), "");
	const lines = editor.render(80).join("");
	assert.ok(lines.includes("a text that comes back") && !lines.includes("\x1b[2m"));
	assert.equal(editor.getText(), "a text that comes back");
});
test("ghost: an answer without a guess", () => {
	const { editor, offer, keys } = make();
	offer.now = undefined;
	assert.ok(!editor.render(80).join("").includes("\x1b[2m"));
	keys(RIGHT);
	assert.equal(editor.getText(), "");
});
test("ghost: a command that the model wrote does not come into the editor", async (t) => {
	const s = await open(t, ["ONE <next>!ls</next>", "TWO <next>\n !!ls</next>", "TWO <next>/quit</next>", "THREE <next>run it</next>"]);
	for (const text of ["go", "more", "again"]) {
		await s.session.prompt(text);
		assert.equal(s.agent.next, undefined);
		for (const typed of ["", "!", "!!", "/q"]) {
			s.editor.setText(typed);
			assert.ok(!s.editor.render(80).join("").includes("\x1b[2m"));
			for (const key of [TAB, RIGHT]) s.editor.handleInput(key);
			assert.equal(s.editor.getText(), typed);
		}
		s.editor.setText("");
	}
	await s.session.prompt("last");
	assert.ok(shows(s.editor, "run it"));
});

test("ghost: only with the answer as the last entry, and no run; also at a new start, not after a loss", async (t) => {
	const s = await open(t, ["ONE\n<next>run the tests</next>", slowTool, "TWO <next>commit it</next>"]);
	const ghost = () => s.agent.next;
	assert.equal(ghost(), undefined);
	await s.session.prompt("go");
	assert.equal(ghost(), "run the tests");
	assert.ok(shows(s.editor, "run the tests"));
	s.agent.state.isStreaming = true; // such an answer can also be in the middle of a run
	assert.equal(ghost(), undefined);
	s.agent.state.isStreaming = false;
	assert.deepEqual(s.session.messages.at(-1).content, [{ type: "text", text: "ONE" }]);
	assert.match(JSON.stringify((await s.peer.history()).at(-1).model), /<next>run the tests/); // the web page has it
	const again = await openTerminal(s.live.link);
	t.after(again.close);
	assert.equal(await until("the new start", () => again.agent.next), "run the tests");
	const { promise: slow, resolve: answer } = Promise.withResolvers();
	const branch = s.live.link.branch.bind(s.live.link);
	s.live.link.branch = (key) => Object.assign(Object.create(branch(key)), { submit: () => slow });
	const sends = s.session.prompt("on its way");
	await until("the text on its way", () => ghost() === undefined);
	answer();
	await sends;
	s.live.link.branch = branch;
	await s.send("from the page");
	await until("the run", () => s.session.isStreaming);
	assert.equal(ghost(), undefined);
	await s.session.abort();
	assert.equal(ghost(), undefined);
	await s.session.prompt("more");
	assert.equal(ghost(), "commit it");
	const [old] = [s.agent];
	s.proxy.cut();
	await s.lost();
	assert.equal(old.next, undefined);
	await s.again();
	assert.equal(await until("the new attach", () => ghost()), "commit it");
});

test("ghost: the user's library files give no warning of Node at a start", () => {
	const { NODE_OPTIONS: _, PI_ROAM_TOKEN: __, ...env } = process.env;
	const { stderr } = spawnSync(process.execPath, [fileURLToPath(new URL("../bin/pi-roam-tui.mjs", import.meta.url))], { env, encoding: "utf8" });
	assert.match(stderr, /^Usage: [^\n]+\n$/);
	const { status, stderr: rest } = spawnSync(process.execPath, ["--input-type=module", "-e", `await import(${JSON.stringify(new URL("../src/runtime.mjs", import.meta.url).href)})`], { env, encoding: "utf8" });
	assert.deepEqual({ status, rest }, { status: 0, rest: "" });
});
