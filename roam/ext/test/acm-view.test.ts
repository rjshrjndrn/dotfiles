// The view of acm as a table: entries and messages in, the request out. No server.
import assert from "node:assert/strict";
import { test } from "node:test";
import { type Entry, fold, type Limits, mapText, type Message, type State, view } from "../src/acm-view.ts";
import { textOf } from "./open.ts";

const LIMITS: Limits = { cacheTools: ["bash"], cacheMinChars: 100, previewChars: 10 };
const NOTE = `<acm-context>
acm manages this context: old tool results become stubs, earlier parts can be slid away.
Nothing is lost: acm_recall({"query":"key words"}) searches this and older sessions,
acm_recall({"id":N}) reads 1 entry. Do not guess content that you do not see.
</acm-context>`;

const said = (role: string, timestamp: number, content: string | object[]) =>
	({ role, timestamp, content: typeof content === "string" ? [{ type: "text", text: content }] : content }) as unknown as Message;
const user = (timestamp: number, text: string | object[]) => said("user", timestamp, text);
const answer = (timestamp: number, content: string | object[], totalTokens = 0) => ({ ...said("assistant", timestamp, content), usage: { totalTokens } }) as Message;
const result = (timestamp: number, toolCallId: string, text: string | object[], toolName = "bash") => ({ ...said("toolResult", timestamp, text), toolCallId, toolName }) as Message;
const entry = (id: number, message: Message): Entry => ({ id, kind: "pi.any", model: [message] });
const pin = (id: number, data: object): Entry => ({ id, kind: "roamtui.ext.acm.pin", data });
const live = (state: State) => [...state.pins.keys()].sort((a, b) => a - b);

/** The state of a history, with the messages of the pins as acm.ts reads them. */
function stateOf(history: Entry[]) {
	const state = fold(history);
	for (const [id, found] of state.pins) found.message = history.find((one) => one.id === id)?.model?.[0];
	return state;
}
const system = { ...said("system", 1, "SYSTEM") } as Message;
const texts = (rows: ReturnType<typeof view>) => rows.map(({ message }) => textOf(message));

test("fold: a pin lives from its last add until its del", () => {
	const at = 5;
	for (const [name, changes, pins] of [
		["add", [{ add: [{ id: 3, at }, { id: 1, at }] }], [1, 3]],
		["add, del", [{ add: [{ id: 3, at }, { id: 1, at }] }, { del: [3] }], [1]],
		["add, del, add again", [{ add: [{ id: 3, at }] }, { del: [3] }, { add: [{ id: 3, at }] }], [3]],
		["del of no pin", [{ del: [3] }], []],
		["add 2 times, del", [{ add: [{ id: 3, at }] }, { add: [{ id: 3, at }] }, { del: [3] }], []],
	] as const) {
		const history = changes.map((data, n) => pin(10 + n, data));
		assert.deepEqual(live(fold(history)), pins, name);
	}
	assert.deepEqual(live(fold([{ ...pin(10, { add: [{ id: 3, at }] }), kind: "other.pin" }])), [], "an entry of another plugin");
});

test("fold: parts of a history, also read 2 times, give the state of the whole one", () => {
	const history = [
		...[entry(1, user(1, "a")), entry(2, user(1, "b")), pin(3, { add: [{ id: 1, at: 1 }] }), pin(4, { del: [1] })],
		...[{ id: 5, kind: "roamtui.ext.acm.briefing", data: { text: "old" } }, { id: 6, kind: "roamtui.ext.acm.briefing", data: { text: "new" } }],
		...[{ id: 7, kind: "roamtui.ext.acm.slide", head: 2, data: { call: "s" } }, { id: 8, kind: "pi.compaction", head: 5 }, pin(9, { add: [{ id: 2, at: 1 }] })],
	];
	const whole = fold(history);
	assert.deepEqual([live(whole), whole.briefing, whole.slide, whole.last], [[2], "old", 2, 9]);
	const parts = fold(history.slice(0, 4));
	for (const part of [history.slice(0, 4), history.slice(2, 6), history, []]) fold(part, parts);
	assert.deepEqual(parts, whole);
});

test("view: each message has the id of its own entry", () => {
	const results = ["a", "b", "c"].map((call) => result(7, call, call));
	const steers = [user(9, "one"), user(9, "two"), user(9, "three")];
	const messages = [user(1, "q"), ...results, ...steers];
	const history = messages.map((message, n) => entry(20 + n, message));
	const ids = (kept: Message[]) => view(kept, stateOf(history)).map(({ id }) => id);
	assert.deepEqual(ids(messages), [20, 21, 22, 23, 24, 25, 26], "3 parallel results and 3 messages of 1 time");
	assert.deepEqual(ids(messages.slice(5)), [25, 26], "the first messages of that time left the context");
	assert.deepEqual(ids([...results].reverse()), [23, 22, 21], "the order of the calls");
	assert.deepEqual(ids([user(1, "q"), result(1, "x", "Tool result unavailable")]), [20, undefined], "a result that Roam made for the request");
});

test("view: the note, the pins in id order, then the rest; a pin shows 1 time", () => {
	const history = [
		...[entry(2, user(2, "first")), entry(4, user(4, "second")), entry(6, user(6, "third")), entry(8, user(8, "last"))],
		pin(9, { add: [{ id: 6, at: 6 }, { id: 8, at: 8 }, { id: 2, at: 2 }] }),
	];
	const summary = user(7, "<summary>");
	const messages = [system, summary, user(8, "last")];
	const state = stateOf([...history, { id: 10, kind: "pi.compaction", head: 8, model: [summary] }]);
	const rows = view(messages, state, LIMITS);
	assert.deepEqual(texts(rows), ["SYSTEM", NOTE, "[pinned:2 user]\nfirst", "[pinned:6 user]\nthird", "<summary>", "last"]);
	assert.deepEqual(rows.map(({ id, pin = false }) => [id, pin]), [[undefined, false], [undefined, false], [2, true], [6, true], [10, false], [8, true]]);
	assert.ok(rows.slice(1, 4).every(({ message }) => message.role === "user"));
	assert.deepEqual(rows.slice(4).map(({ message }) => message), messages.slice(1), "the rest is not changed");
	assert.equal(JSON.stringify(view(messages, stateOf([...history, { id: 10, kind: "pi.compaction", head: 8, model: [summary] }]), LIMITS)), JSON.stringify(rows));
	assert.deepEqual(texts(view([user(8, "last")], state, LIMITS)).slice(0, 2), [NOTE, "[pinned:2 user]\nfirst"], "no system message");
	assert.deepEqual(texts(view([system], fold([]), LIMITS)), ["SYSTEM", NOTE]);
});

test("view: a pin with another time or without an entry is dead", () => {
	const history = [entry(2, user(2, "wrong")), entry(4, user(4, "kept")), pin(9, { add: [{ id: 2, at: 99 }, { id: 4, at: 99 }, { id: 3, at: 3 }] })];
	const rows = view([system, user(4, "kept")], stateOf(history), LIMITS);
	assert.deepEqual(texts(rows), ["SYSTEM", NOTE, "kept"]);
	assert.ok(rows.every(({ pin }) => !pin));
});

test("view: the text of a pin", () => {
	const image = { type: "image", data: "AAAA", mimeType: "image/png" };
	const call = (name: string, args: object) => ({ type: "toolCall", id: "c", name, arguments: args });
	const thinking = { type: "thinking", thinking: "SECRET THOUGHT" };
	for (const [message, text] of [
		[user(1, "a\nb"), "[pinned:5 user]\na\nb"],
		[{ role: "user", timestamp: 1, content: "plain" } as Message, "[pinned:5 user]\nplain"],
		[user(1, [{ type: "text", text: "see" }, image]), "[pinned:5 user]\nsee\n[image]"],
		[answer(1, [thinking, { type: "text", text: "now" }, call("bash", { command: "ls" }), call("read", { path: "a" })]), '[pinned:5 assistant]\nnow\ncall bash {"command":"ls"}\ncall read {"path":"a"}'],
		[result(1, "c", "out"), "[pinned:5 bash]\nout"],
		[result(1, "c", "x".repeat(300)), `[pinned:5 bash]\n${"x".repeat(10)}\n[acm: the first 10 of 300 characters. The rest: acm_recall({"id":5,"offset":10}) or acm_recall({"id":5,"pattern":"plain text"})]`],
	] as const) {
		const state = stateOf([entry(5, message), pin(6, { add: [{ id: 5, at: 1 }] })]);
		assert.equal(texts(view([], state, LIMITS)).at(-1), text);
	}
});

test("view: the note has the briefing; without limits there is no note and no cut, but the pins stay", () => {
	const history = [entry(2, user(2, "old")), entry(3, result(3, "c", "x".repeat(300))), pin(4, { add: [{ id: 2, at: 2 }] }), { id: 5, kind: "roamtui.ext.acm.briefing", data: { text: "- a note\n- b" } }];
	const messages = [system, result(3, "c", "x".repeat(300))];
	assert.equal(texts(view(messages, stateOf(history), LIMITS))[1], NOTE.replace("</acm", "- a note\n- b\n</acm"));
	assert.match(texts(view(messages, stateOf(history), LIMITS))[3], /^x{10}\n\[acm: /);
	assert.deepEqual(texts(view(messages, stateOf(history))), ["SYSTEM", "[pinned:2 user]\nold", "x".repeat(300)]);
});

test("mapText: line 1, then 1 row for each message", () => {
	const messages = [system, user(2, `<sender kind="person" person="${"0".repeat(80)}" name="A"/>q\n  two`), answer(3, "a", 1000), answer(4, [{ type: "toolCall", id: "c", name: "bash", arguments: { command: "ls" } }], 81_400), result(5, "c", `${"y".repeat(79)}\u{1f600}`), result(6, "d", "[cleared: bash | id 9]")];
	const history = [entry(1, user(1, "p")), ...messages.slice(1).map((message, n) => entry(n + 2, message)), pin(9, { add: [{ id: 1, at: 1 }, { id: 2, at: 2 }] })];
	const rows = view(messages, stateOf(history));
	assert.equal(mapText(rows, 200_000, 120), `Context: 81k of 200k (41 %). Pins: 2. Cleared: 1. Slide: before 120.
- | system | SYSTEM
1 | user | pin | [pinned:1 user] p
2 | user | pin | q two
3 | assistant | a
4 | assistant | call bash {"command":"ls"}
5 | bash | ${"y".repeat(79)}
6 | bash | [cleared: bash | id 9]`);
	assert.match(mapText(rows.slice(0, 3)), /^Context: unknown\. Pins: 2\. Cleared: 0\. Slide: none\.\n/);
});
