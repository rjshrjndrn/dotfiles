// The branches of a Roam session in pi's own tree. A fork keeps the ids of the old entries.
import assert from "node:assert/strict";
import { test } from "node:test";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { Branches } from "../src/branches.mjs";

const user = (id) => ({ id, kind: "pi.user", model: [{ role: "user", content: `u${id}`, timestamp: id }] });
const answer = (id) => ({ id, kind: "pi.assistant", model: [{ role: "assistant", content: [{ type: "text", text: `a${id}` }] }] });
const system = (id) => ({ id, kind: "pi.system" });
const texts = (entries) => entries.map(({ message: { content } }) => (typeof content === "string" ? content : content[0].text));

function open() {
	const pi = SessionManager.inMemory("/tmp");
	const branches = new Branches(pi);
	const all = () => texts(pi.getEntries());
	/** The texts from the first message to this pi entry. */
	const path = (id) => texts(id === null ? [] : pi.getBranch(id));
	const find = (text) => pi.getEntries().find((e) => texts([e])[0] === text).id;
	return { pi, branches, all, path, find };
}
const root = [user(1), system(2), answer(3), user(4), answer(5), system(6)];

test("branches: a branch from the middle hangs at its entry, and no entry comes 2 times", () => {
	const t = open();
	t.branches.add("1", root);
	// The entries that a fork has from its parent are in its history too.
	t.branches.add("7", [...root.slice(0, 3), user(8), answer(9)]);
	assert.deepEqual(t.all(), ["u1", "a3", "u4", "a5", "u8", "a9"]);
	assert.deepEqual(t.path(t.find("a9")), ["u1", "a3", "u8", "a9"]);
	assert.deepEqual(t.path(t.find("a5")), ["u1", "a3", "u4", "a5"]);
});
test("branches: the order of the branches changes nothing, so main can be the first", () => {
	const t = open();
	t.branches.add("7", [...root.slice(0, 3), user(8), answer(9)]);
	t.branches.add("1", root);
	assert.deepEqual(t.path(t.find("a9")), ["u1", "a3", "u8", "a9"]);
	assert.deepEqual(t.path(t.find("a5")), ["u1", "a3", "u4", "a5"]);
	assert.equal(t.all().length, 6);
});
test("branches: a branch from the middle of 300 entries, and a branch of that branch", () => {
	const t = open();
	const long = Array.from({ length: 300 }, (_, i) => (i % 2 ? answer(i + 1) : user(i + 1)));
	t.branches.add("1", long);
	t.branches.add("301", [user(302), answer(303)], 150);
	t.branches.add("304", [user(305)], 302);
	assert.equal(t.all().length, 303);
	assert.equal(new Set(t.all()).size, 303);
	assert.equal(t.path(t.find("a303")).length, 152);
	assert.deepEqual(t.path(t.find("u305")).slice(-3), ["a150", "u302", "u305"]);
});
test("branches: other branches do not move pi from its place", () => {
	const t = open();
	t.branches.add("1", root);
	t.pi.branch(t.find("a5"));
	t.branches.add("7", [user(8)], 3);
	assert.equal(t.pi.getLeafId(), t.find("a5"));
	const empty = open();
	empty.branches.add("7", [user(8)]);
	assert.equal(empty.pi.getLeafId(), null);
});
test("branches: live entries go on at the newest entry of their branch", () => {
	const t = open();
	t.branches.add("1", root);
	t.branches.add("7", [user(8)], 3);
	assert.equal(t.branches.newest("7"), 8);
	t.branches.add("7", [user(8), answer(9)], t.branches.newest("7"));
	assert.deepEqual(t.path(t.find("a9")), ["u1", "a3", "u8", "a9"]);
	assert.deepEqual([t.branches.newest("7"), t.branches.newest("1"), t.branches.newest("99")], [9, 6, 0]);
	assert.equal(t.all().length, 6);
});

const TARGETS = [
	["an old answer: the branch ends after it", "a3", { from: "1", at: 3 }],
	["an old user message: the branch ends before it", "u4", { from: "1", at: 3 }],
	["the newest answer: the entries without a message after it count too, so Roam makes no branch", "a5", { from: "1", at: 6 }],
	["the first user message: an empty branch", "u1", { from: "1" }],
	["an entry of another branch", "a9", { from: "7", at: 9 }],
	["the first message of a branch: the parent has the entry before it", "u8", { from: "1", at: 3 }],
];
for (const [name, text, want] of TARGETS)
	test(`target: ${name}`, () => {
		const t = open();
		t.branches.add("1", root);
		t.branches.add("7", [system(7), user(8), answer(9)], 3);
		assert.deepEqual(t.branches.target(t.find(text)), want);
	});
test("target: a message that ends no Roam entry is an error, not an empty branch", () => {
	const t = open();
	const two = { id: 1, kind: "x.two", model: [...user(1).model, ...answer(2).model] };
	t.branches.add("1", [two]);
	assert.throws(() => t.branches.target(t.pi.appendMessage(answer(3).model[0])), /no branch can end there/);
	assert.deepEqual(t.branches.target(t.find("a2")), { from: "1", at: 1 });
});
test("branches: the summary of a branch is pi's own entry, with its cost, and a select of it goes after it", () => {
	const t = open();
	const usage = { input: 5, output: 1 };
	const model = [{ role: "user", content: [{ type: "text", text: "for the model" }], timestamp: 9 }];
	const summary = { id: 8, kind: "roamtui.tree.summary", data: { id: "q", summary: "S", usage }, model };
	t.branches.add("1", root);
	t.branches.add("7", [...root.slice(0, 3), summary, user(9)]);
	const entry = t.pi.getEntries().find(({ type }) => type === "branch_summary");
	assert.deepEqual([entry.summary, entry.usage, entry.parentId], ["S", usage, t.pi.getEntries()[1].id]);
	assert.deepEqual(t.branches.target(entry.id), { from: "7", at: 8 });
	t.branches.show("7");
	assert.deepEqual(t.pi.buildSessionContext().messages.map(({ role }) => role), ["user", "assistant", "branchSummary", "user"]);
});
