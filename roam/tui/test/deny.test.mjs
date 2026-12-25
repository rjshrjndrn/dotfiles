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
	assert.equal(deny.refusedInput("!ls /"), "Not in pi-roam yet: !command");
	for (const text of ["hello", "/tree", "/fork", "/clone", "/quit", "/ping", "say /new", "", "/constructor", "/names"])
		assert.equal(deny.refusedInput(text), undefined);
});

/** What a text does: [who got it, what]. `key`: Alt+Enter in a run, where pi sends each text as a prompt. */
function typed(text, key, connected = true) {
	const got = [];
	const does = Object.fromEntries(Object.keys(actions({})).map((name) => [name, (words) => got.push([name, words])]));
	const back = [];
	const held = { count: 0, set() {} };
	const editor = new deny.RoamEditor(...SCREEN, { notice: (why) => got.push(["notice", why]), back, held, shut: () => (connected ? undefined : deny.NO_LINK), typed() {}, does });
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

test("the lists of the editor: the commands of pi, and never a local file", async () => {
	const got = [];
	const item = { items: [{ value: "a", label: "a" }], prefix: "" };
	const own = { getSuggestions: async (...args) => (got.push(args), item), applyCompletion: (...args) => args };
	const provider = deny.noFiles(own);
	const ask = (text, force = false, line = 0) => provider.getSuggestions([...Array(line).fill("x"), text], line, text.length, { force });
	for (const text of ["@", "@/", "@~/", '@"/a b', "see @/etc", "./", "see /et", "/name @/", '/name "@~/', "", "word"])
		for (const force of [false, true]) assert.equal(await ask(text, force), null, text);
	for (const text of ["/", "/mod", "  /mod", "/model gp"]) assert.equal(await ask(text), item, text);
	assert.equal(await ask("/mod", false, 1), item);
	assert.equal(await ask("/name /et", true), null);
	assert.equal(got.length, 5);
	assert.equal(await provider.getSuggestions(["/mod @/"], 0, 4, {}), item); // the text after the cursor does not count
	assert.deepEqual(provider.applyCompletion(1, 2), [1, 2]);
});
