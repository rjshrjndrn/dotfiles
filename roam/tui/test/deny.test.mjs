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
	editor.render(80);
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
		const type = (key) => {
			editor.handleInput(key);
			editor.render(80);
		};
		[...keys, ENTER].forEach(type);
		assert.deepEqual(got.splice(0), [want.trim()]);
		editor.addToHistory(want.trim()); // as pi does
		editor.handleInput(UP);
		assert.equal(editor.getText(), want.trim(), "Up gives what went out");
		editor.setText("");
		keys.forEach(type);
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

const [ENTER, UP, DOWN] = ["\r", "\x1b[A", "\x1b[B"];
const pasted = (text) => `\x1b[200~${text}\x1b[201~`;
const lines = (first, count) => [first, ...Array(count - 1).fill("word")].join("\n");
const LONG = `!echo ${"word ".repeat(180)}end`;
/** Each step is what the person does before the next draw: keys, or a function. `runs`: Enter runs the command. */
const SEEN = [
	["8 pasted lines", [pasted(lines("!ls", 8))], false],
	["7 pasted lines", [pasted(lines("!ls", 7))], true],
	["8 pasted lines with !!", [pasted(lines("!!ls", 8))], false],
	["8 pasted lines, then Up to the start", [pasted(lines("!ls", 8)), ...Array(7).fill(UP)], true],
	["1 long line", [pasted(LONG)], false],
	["1 long line, then its start", [pasted(LONG), "\x01"], true], // Ctrl+A
	["9 typed lines", ["!ls", ...Array(8).fill(["\\", ENTER, "word"]).flat()], false],
	["Up: a message from before, its start first", [(s) => s.addToHistory(lines("!ls", 20)), UP], true],
	["Up, then Down to its end", [(s) => s.addToHistory(lines("!ls", 20)), UP, ...Array(19).fill(DOWN)], false],
	["Ctrl+G: pi sets the text of the other editor", [(s) => s.setText(lines("!ls", 8))], false],
	["a smaller window", [(s) => (s.tui.terminal.rows = 40), pasted(lines("!ls", 8)), (s) => (s.tui.terminal.rows = 14)], false],
	["a smaller window, then the old size", [(s) => (s.tui.terminal.rows = 40), pasted(lines("!ls", 8)), (s) => (s.tui.terminal.rows = 14), (s) => (s.tui.terminal.rows = 40)], true],
	["a window of 7 rows, with 2 rows of the footer", [pasted(lines("!ls", 5)), (s) => (s.tui.terminal.rows = 7)], false],
	["a window of 8 rows", [pasted(lines("!ls", 5)), (s) => (s.tui.terminal.rows = 8)], true],
	["a window of 5 rows, 1 line", ["!ls", (s) => (s.tui.terminal.rows = 5)], true],
	["a paste in the input of Enter", [(s) => s.handleInput(pasted("!ls\npwd"))], false, "no draw"],
	["typed in the input of Enter", [(s) => s.handleInput("!ls")], false, "no draw"],
	["only the end typed in the input of Enter", ["!l", (s) => s.handleInput("s")], true, "no draw"],
	["Up in the input of Enter, after another command", [(s) => s.addToHistory("!rm x"), "!ls", "\x01", (s) => s.handleInput(UP)], false, "no draw"],
	["empty lines before it", [pasted(`\n\n\n \u00a0!ls\nword`)], true],
	["empty lines before it, some of them hidden", [pasted(`\n\n\n${lines("!ls", 6)}`)], true],
	["only the empty lines before it", [pasted(`${"\n".repeat(9)}!ls`), ...Array(9).fill(UP)], false],
	["a long message", [pasted(lines("hello", 8))], true],
	["a long message with a ! in it", [pasted(lines("hello\n!ls", 8))], true],
	["a long message in the input of Enter", [(s) => s.handleInput(pasted(lines("hello", 8)))], true, "no draw"],
];
test("deny: at 24 rows, Enter and Alt+Enter run a !command only if the last draw showed the row of its !", () => {
	for (const [name, steps, runs, noDraw] of SEEN)
		for (const [mode, enter] of [["regular", (s) => s.handleInput(ENTER)], ["fullscreen", (s) => s.actionHandlers.get("app.message.followUp")()]]) {
			let all = [];
			const tui = { requestRender() {}, terminal: { rows: 24 } };
			const visible = () => all.slice(-tui.terminal.rows);
			Object.defineProperty(tui, ...(mode === "regular" ? ["previousLines", { get: () => all }] : ["getScreenLines", { value: visible }]));
			const [got, notices] = [[], []];
			const keys = { matches: (data, id) => ({ "tui.input.submit": ENTER, "tui.editor.cursorUp": UP, "tui.editor.cursorDown": DOWN, "tui.editor.cursorLineStart": "\x01" })[id] === data };
			const s = new deny.RoamEditor(tui, SCREEN[1], keys, { notice: (why) => notices.push(why), back: [], held: { count: 0, set() {} }, shut() {}, typed() {}, does: {}, bang() {} });
			s.onSubmit = (text) => got.push(text.trim());
			s.onAction("app.message.followUp", () => got.push(s.getText()));
			const draw = () => {
				all = [...Array(30).fill("of before"), ...s.render(80).map((row) => row.replace(/\x1b_[^\x07]*\x07/g, "")), "footer", "footer"];
				return visible().some((row) => row.trim().startsWith("!"));
			};
			let shown = draw();
			for (const [at, step] of steps.entries()) {
				typeof step === "string" ? s.handleInput(step) : step(s);
				if (!noDraw || at < steps.length - 1) shown = draw();
			}
			const [text, cursor] = [s.getText(), s.getCursor()];
			const command = text.trim().startsWith("!");
			if (command && !noDraw) assert.equal(shown, runs, `${name}: the screen`);
			enter(s);
			if (runs) assert.deepEqual([got, notices], [[text.trim()], []], name);
			else {
				assert.deepEqual([got, notices, s.getText(), s.getCursor()], [[], [deny.UNSEEN], text, cursor], name);
				tui.terminal.rows = Math.max(tui.terminal.rows, 14); // in a smaller one, no key can show it
				for (let left = 25; left > 0 && !draw(); left--) s.handleInput(name.startsWith("only the empty") ? DOWN : UP);
				enter(s);
				assert.deepEqual([got, notices.length, s.getText()], [[text.trim()], 1, ""], `${name}: its start is there now`);
			}
		}
});
