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
	const offer = { now: { id: 5, text: "run the tests" } };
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
		assert.ok(!shows(editor, "run the tests"));
		keys(ENTER);
		assert.deepEqual([editor.getText(), sent], ["", ["run the tests"]]);
		assert.ok(!shows(editor, "run"), "the answer is still the last entry: the text did not arrive yet");
	}
});
test("ghost: another key ends it, until the next answer", () => {
	for (const pressed of [["x", DELETE], ["r", DELETE], [ESC], [ENTER], ["\x1b[D"], ["\x1b[A"]]) {
		const { editor, offer, keys, sent } = make();
		keys(...pressed);
		assert.deepEqual([shows(editor, "run"), editor.getText(), sent], [false, "", []], JSON.stringify(pressed));
		keys(TAB);
		assert.equal(editor.getText(), "");
		offer.now = { id: 9, text: "commit it" };
		assert.ok(shows(editor, "commit it"));
	}
});
test("ghost: not with a text in the editor, also after that text goes", () => {
	const { editor, offer, back } = make();
	const { now } = offer;
	offer.now = undefined; // a run
	editor.setText("a draft");
	assert.ok(!shows(editor, "run"));
	offer.now = now;
	assert.ok(!shows(editor, "run"));
	editor.setText("");
	assert.ok(!shows(editor, "run"));
	offer.now = undefined; // the session changes, but does not
	editor.setText("another draft");
	editor.render(80);
	Object.assign(offer, { now });
	editor.setText("");
	assert.ok(!shows(editor, "run"));
	offer.now = { id: 9, text: "commit it" };
	back.push("a text that comes back");
	assert.ok(!shows(editor, "commit"));
	assert.equal(editor.getText(), "a text that comes back");
});
test("ghost: no offer, or an answer without a guess", () => {
	const { editor, offer, keys } = make();
	for (offer.now of [undefined, { id: 6, text: undefined }]) {
		assert.ok(!shows(editor, ""));
		keys(RIGHT);
		assert.equal(editor.getText(), "");
	}
});

test("ghost: only with the answer as the last entry, and no run; also at a new start, not after a loss", async (t) => {
	const s = await open(t, ["ONE\n<next>run the tests</next>", slowTool, "TWO <next>commit it</next>"]);
	const ghost = () => s.agent.next?.text;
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
	assert.equal(await until("the new start", () => again.agent.next?.text), "run the tests");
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
