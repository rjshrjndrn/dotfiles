import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { actions } from "../src/actions.mjs";
import * as deny from "../src/deny.mjs";
import { SCREEN } from "./terminal.mjs";

// Not an export of pi, so by its path: this test must read the exact code that runs.
const main = fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"));
const source = readFileSync(new URL("./modes/interactive/interactive-mode.js", `file://${main}`), "utf8");
const names = (pattern) => [...new Set([...source.matchAll(pattern)].map((m) => m[1]))].sort();

/** [what, table, how pi's screen uses it] */
const SCANS = [
	["this.session.X(", deny.SESSION, /this\.session\.(\w+)\(/g],
	["this.runtimeHost.X(", deny.RUNTIME, /this\.runtimeHost\.(\w+)\(/g],
	["SessionManager.X(", deny.STATICS, /\bSessionManager\.(\w+)\(/g],
	["sessionManager.X(", deny.SESSION_MANAGER, /\bsessionManager\.(\w+)\(/g],
	["/command", deny.COMMANDS, /text(?: === |\.startsWith\()"(\/[\w-]+) ?"/g],
	["onAction(key)", deny.KEYS, /onAction\("([\w.]+)"/g],
];
for (const [what, table, pattern] of SCANS)
	test(`deny: each ${what} of pi's screen has a rule, and no rule is old`, () => {
		const used = names(pattern);
		assert.ok(used.length > 3);
		assert.deepEqual(used, Object.keys(table).sort());
		for (const [name, rule] of Object.entries(table))
			assert.ok(rule === "roam" || rule === "read" || typeof rule.text === "string", name);
	});
test("deny: what Roam does for a command, a key or pi's runtime has an action, and only that", () => {
	const roam = (table) => Object.keys(table).filter((name) => table[name] === "roam");
	const escape = "app.interrupt"; // pi has no onAction for it
	assert.deepEqual([escape, ...roam(deny.COMMANDS), ...roam(deny.KEYS), ...roam(deny.RUNTIME)].sort(), Object.keys(actions({})).sort());
});
test("deny: a refused member shows its name, gives its empty value and never throws", async () => {
	for (const table of [deny.SESSION, deny.RUNTIME, deny.STATICS, deny.SESSION_MANAGER]) {
		const said = [];
		const kept = () => "kept";
		const target = Object.fromEntries(Object.keys(table).map((name) => [name, kept]));
		deny.apply(target, table, (text) => said.push(text));
		for (const [name, rule] of Object.entries(table)) {
			said.length = 0;
			const value = await target[name]("x", {});
			if (typeof rule === "string") assert.equal(value, "kept", name);
			else assert.deepEqual(said, [rule.text], name);
		}
	}
	assert.equal(deny.SESSION.compact.text, "Not in pi-roam yet: compaction by an extension");
	assert.deepEqual(await deny.RUNTIME.importFromJsonl.answer(), { cancelled: true });
	assert.deepEqual(await deny.STATICS.list.answer(), []);
});
test("deny: typed commands", () => {
	for (const text of ["/share", " /import now ", "/settings"])
		assert.equal(deny.refusedInput(text), `Not in pi-roam yet: ${text.trim().split(" ")[0]}`);
	for (const text of ["hello", "/tree", "/fork", "/clone", "/quit", "/ping", "say /new", "", "/constructor", "/names"])
		assert.equal(deny.refusedInput(text), undefined);
});

/** What a text does: [who got it, what]. `key`: Alt+Enter in a run, where pi sends each text as a prompt. */
function typed(text, key, connected = true, why) {
	const got = [];
	const does = Object.fromEntries(Object.keys(actions({})).map((name) => [name, (words) => got.push([name, words])]));
	const back = [];
	const held = { count: 0, set() {} };
	const editor = new deny.RoamEditor(...SCREEN, { notice: (why) => got.push(["notice", why]), back, held, shut: () => (connected ? undefined : deny.NO_LINK), typed: (own) => got.push(["prompt", own]), does, bang: () => why });
	editor.onSubmit = (own) => got.push(["pi's Enter", own]);
	editor.onAction("app.message.followUp", () => got.push(["queue", editor.getText()]));
	editor.setText(text);
	if (key) editor.actionHandlers.get("app.message.followUp")();
	else {
		editor.setText(""); // as pi's editor does before it gives the text
		editor.onSubmit(text);
	}
	return { got, back, left: editor.getText() };
}
test("deny: Alt+Enter with a command does what Enter does: Roam never gets a command as a prompt", () => {
	for (const word of [...Object.keys(deny.COMMANDS), "!ls"])
		for (const text of [word, `${word} two  words`, ` ${word}`]) assert.deepEqual(typed(text, true), typed(text), text);
	assert.deepEqual(typed("/compact  only names", true), { got: [["/compact", "only names"]], back: [], left: "" });
	assert.deepEqual(typed("/quit", true).got, [["pi's Enter", "/quit"]]);
	assert.deepEqual(typed("/settings", true).got, [["notice", "Not in pi-roam yet: /settings"]]);
	for (const text of ["hello", "say /compact", "/names", "/ping x"]) assert.deepEqual(typed(text, true), { got: [["queue", text]], back: [], left: text });
});
test("deny: !command goes to pi's Enter, but not as a prompt; else a reason, and the text stays", () => {
	for (const key of [false, true]) {
		assert.deepEqual(typed("!ls /", key), { got: [["pi's Enter", "!ls /"]], back: [], left: "" });
		assert.deepEqual(typed("!ls /", key, false), { got: [["notice", deny.NO_LINK]], back: [], left: "!ls /" });
		assert.deepEqual(typed(" !ls", key, true, "a reason"), { got: [["notice", "Not run: a reason"]], back: [], left: " !ls" });
	}
	const words = typed("hello").got;
	assert.deepEqual(words, [["prompt", "hello"], ["pi's Enter", "hello"]]);
});
test("deny: a text that comes back never becomes a !command, alone or with others", () => {
	for (const [back, draft, want] of [
		[["!rm -r x"], "", "message: !rm -r x"],
		[["!!ls"], "", "message: !!ls"],
		[[" \n!ls"], "", "message:  \n!ls"],
		[["!ls", "words for the agent"], "draft", "message: !ls\n\nwords for the agent\n\ndraft"],
		[["words for the agent"], "!ls", "words for the agent\n\n!ls"],
		[["hello !"], "", "hello !"],
		[[], "!ls", "!ls"], // typed here
	]) {
		const editor = new deny.RoamEditor(...SCREEN, { notice() {}, back, held: { count: 0, set() {} }, shut() {}, typed() {}, does: {} });
		editor.setText(draft);
		editor.render(80);
		editor.render(80);
		assert.equal(editor.getText(), want);
	}
});
test("deny: Enter runs only a ! that the person sees, not one in a large paste, which shows as [paste #1]", () => {
	const lines = "text\n".repeat(12);
	const [ENTER, UP] = ["\r", "\x1b[A"];
	const paste = (text) => `\x1b[200~${text}\x1b[201~`;
	for (const [keys, want] of [
		[[paste(`![logo](x.png)\n${lines}`)], `message: ![logo](x.png)\n${lines}`],
		[[paste(`!!${"x".repeat(1100)}`)], `message: !!${"x".repeat(1100)}`],
		[[" ", paste(`\n !ls\n${lines}`)], `message:  \n !ls\n${lines}`],
		[[paste(`!ls\n${lines}`), paste(`!ls\n${lines}`)], `message: !ls\n${lines}!ls\n${lines}`],
		[["!", paste(`cat <<X\n${lines}X`)], `!cat <<X\n${lines}X`], // the person sees "![paste #1 +14 lines]"
		[["!", paste(`!ls\n${lines}`)], `!!ls\n${lines}`],
		[[paste("!ls\npwd")], "!ls\npwd"], // it shows as it is
		[["see ", paste(`!ls\n${lines}`)], `see !ls\n${lines}`],
		[[paste(`# Title\n${lines}`)], `# Title\n${lines}`],
	]) {
		const got = [];
		const editor = new deny.RoamEditor(...SCREEN, { notice() {}, back: [], held: { count: 0, set() {} }, shut() {}, typed() {}, does: {}, bang() {} });
		editor.onSubmit = (own) => got.push(own.trim()); // pi trims it too
		editor.onAction("app.message.followUp", () => got.push(editor.getExpandedText().trim()));
		for (const key of [...keys, ENTER]) editor.handleInput(key);
		assert.deepEqual(got.splice(0), [want.trim()]);
		editor.addToHistory(want.trim()); // as pi does
		editor.handleInput(UP);
		assert.equal(editor.getText(), want.trim(), "Up gives what went out");
		editor.setText("");
		for (const key of keys) editor.handleInput(key);
		editor.actionHandlers.get("app.message.followUp")(); // Alt+Enter
		assert.deepEqual(got, [want.trim()]);
	}
});
test("deny: a command that takes no words, with words: a notice, and the text comes back", () => {
	for (const text of ["/quit now", "/tree of life"]) {
		const { got, back } = typed(text);
		assert.deepEqual([got, back], [[["notice", `${text.split(" ")[0]} takes no words.`]], [text]]);
	}
	assert.equal(deny.refusedInput("/radius"), "Not in pi-roam yet: /radius"); // pi sends it as a text
});
test("deny: a command of Roam with words, without a connection: the words come back", () => {
	for (const key of [false, true]) assert.deepEqual(typed("/compact keep the 3 decisions", key, false).back, ["/compact keep the 3 decisions"]);
	assert.deepEqual(typed("/model", false, false).back, []);
	assert.deepEqual(typed("/compact x").back, []);
});
