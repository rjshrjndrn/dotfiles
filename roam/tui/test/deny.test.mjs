import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { actions } from "../src/actions.mjs";
import * as deny from "../src/deny.mjs";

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
test("deny: the commands and keys of Roam have an action, and only they", () => {
	const roam = (table) => Object.keys(table).filter((name) => table[name] === "roam");
	assert.deepEqual([...roam(deny.COMMANDS), ...roam(deny.KEYS)].sort(), Object.keys(actions({})).sort());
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
	assert.deepEqual(await deny.RUNTIME.fork.answer(), { cancelled: true });
	assert.deepEqual(await deny.STATICS.list.answer(), []);
});
test("deny: typed commands", () => {
	for (const text of ["/new", " /import now ", "/resume", "/settings"])
		assert.equal(deny.refusedInput(text), `Not in pi-roam yet: ${text.trim().split(" ")[0]}`);
	assert.equal(deny.refusedInput("!ls /"), "Not in pi-roam yet: !command");
	for (const text of ["hello", "/tree", "/quit", "/ping", "say /new", "", "/constructor", "/names"])
		assert.equal(deny.refusedInput(text), undefined);
});
