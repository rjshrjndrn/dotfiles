// The view of acm as a table: entries and messages in, the request out. No server.
import assert from "node:assert/strict";
import { test } from "node:test";
import { forCopy } from "../src/acm-copy.ts";
import { type Entry, fold, isQuestion, type Limits, mapText, type Message, type State, toClear, view } from "../src/acm-view.ts";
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

test("isQuestion: an input of Roam that is no report", () => {
	const from = (author?: object, more: object = {}): Entry => ({ id: 1, kind: "pi.harness.input", model: [user(1, "q")], data: { author }, ...more });
	const drawn = (author: object) => from(author, { kind: "roamtui.any.send", data: { harness: "drawn", author, drawn: {} } });
	const [person, helper] = [{ kind: "person", name: "helper" }, { kind: "subagent", name: "main" }];
	const main = { kind: "conversation", conversation: "1", name: "main" };
	for (const one of [from(person), from({ kind: "agent", name: "x" }), from({ ...main, main: true }), from(main), drawn(person), from(), from(undefined, { data: undefined })])
		assert.ok(isQuestion(one), JSON.stringify(one));
	const other = { data: { author: person } };
	const none = [from(helper), from({ kind: "plugin", name: "main" }), from({ ...main, name: "helper" }), drawn(helper), from(person, { ...other, kind: "pi.user" }), from(person, { ...other, kind: "x.y" })];
	for (const one of [...none, from(person, { head: 1 }), from(person, { model: [answer(1, "a")] }), from(person, { model: undefined })]) assert.ok(!isQuestion(one), JSON.stringify(one));
});

test("fold: a kept entry is a pin of itself until its del", () => {
	const kept: Entry = { id: 3, kind: "roamtui.ext.acm.kept", model: [user(9, "[user]\nold")] };
	const state = stateOf([kept, entry(4, user(9, "q"))]);
	assert.deepEqual(texts(view([], state)), ["[pinned:3 user]\n[user]\nold"]);
	assert.deepEqual(texts(view([user(9, "[user]\nold"), user(9, "q")], state)), ["[user]\nold", "q"], "in the request, it is there 1 time");
	assert.deepEqual(live(fold([kept, pin(5, { del: [3] })])), []);
	assert.deepEqual(live(fold([{ ...kept, kind: "other.kept" }])), []);
});

const COPY = "[acm copy] From the source session: its ids open other entries here. Search with a query.";
const acmEntry = (id: number, name: string, more: object): Entry => ({ id, kind: `roamtui.ext.acm.${name}`, ...more });
const cut = (id: number, head: number, note = "[acm slide]") => acmEntry(id, "slide", { head, model: [user(id, note)], data: { call: "s", clearBefore: head } });
const question = (id: number, text: string): Entry => ({ ...entry(id, user(id, text)), kind: "pi.harness.input" });

test("forCopy: the pins and carried messages that the copy does not get are 1 entry at its front", () => {
	const history = [
		...[question(2, "first"), entry(3, result(3, "c", "out\nend")), entry(4, answer(4, "dead")), question(5, "the question")],
		...[entry(6, answer(6, "a")), pin(7, { add: [{ id: 6, at: 6 }, { id: 3, at: 3 }, { id: 2, at: 2 }, { id: 4, at: 99 }] })],
		...[acmEntry(8, "clear", { data: { ids: [3] } }), acmEntry(9, "briefing", { data: { text: "notes" } }), cut(10, 6), question(11, "last")],
	];
	const active = [history[8], ...history.slice(4, 8), history[9]];
	const [kept, ...rest] = forCopy(active, history);
	assert.deepEqual(kept, { kind: "roamtui.ext.acm.kept", model: [user(5, "[user]\nfirst\n\n[bash]\nout\nend\n\n[user]\nthe question")] });
	assert.deepEqual(rest.map(({ kind }) => kind), ["roamtui.ext.acm.slide", "pi.any", "roamtui.ext.acm.briefing", "pi.harness.input"], "no pin and no clear");
	assert.deepEqual([rest[1], rest[2], rest[3]], [history[4], history[7], history[9]]);
	const all = history.slice(0, 6);
	assert.deepEqual(forCopy(all, all), all.slice(0, 5), "a pin of an entry in the copy is no pin there");
});

test("forCopy: the copy gets 5 questions, 2 summaries and their images", () => {
	const image = { type: "image", data: "AAAA", mimeType: "image/png" };
	const summary = (id: number): Entry => ({ id, kind: "pi.compaction", head: id, model: [user(id, `summary ${id}`)] });
	const history = [
		...[1, 2, 3, 4, 5].map((id) => question(id, `question ${id}`)),
		{ ...question(6, ""), model: [user(6, [{ type: "text", text: "see" }, image])] },
		...[7, 9, 11].flatMap((id) => [summary(id), cut(id + 1, id + 1)]),
		entry(13, answer(13, "a")),
	];
	const [kept] = forCopy(history.slice(-2), history);
	const text = [...[2, 3, 4, 5].map((id) => `[user]\nquestion ${id}`), "[user]\nsee", "[user]\nsummary 9", "[user]\nsummary 11"].join("\n\n");
	assert.deepEqual(kept.model, [user(11, [{ type: "text", text }, image])]);
	const copy = [{ ...kept, id: 1 }, cut(2, 2)];
	assert.deepEqual(forCopy([], copy)[0].model, [user(11, [{ type: "text", text }, image])], "a copy of the copy");
});

test("forCopy: the text of the old messages has no tag of Roam with the name of the person", () => {
	const from = (id: number, text: string) => question(id, `<sender kind="person" person="p" name="A"/>\n${text}`);
	const history = [from(1, "first"), from(2, "what is <sender x/> here"), entry(3, answer(3, "a")), cut(4, 3)];
	const [kept] = forCopy(history.slice(2), history);
	assert.deepEqual(kept.model, [user(2, "[user]\nfirst\n\n[user]\nwhat is <sender x/> here")]);
});

test("forCopy: the texts with ids of the source say it, 1 time", () => {
	const two = [{ type: "text", text: "id 42 | text" }, { type: "text", text: "second" }];
	const recalled = entry(2, result(2, "r", two, "acm_recall"));
	const image = { type: "image", data: "AAAA", mimeType: "image/png" };
	const history = [
		...[entry(1, answer(1, "acm_ [acm slide]")), recalled, entry(3, result(3, "s", "[acm] Slide requested: the entries before 1", "acm_slide"))],
		...[entry(4, result(4, "b", "out")), entry(5, result(5, "m", [image, two[1]], "acm_map")), cut(6, 1), acmEntry(7, "briefing", { data: {} })],
	];
	const copy = forCopy(history, history);
	const told = (message: Message, content: object[]) => [{ ...message, content }];
	assert.deepEqual(copy.map(({ model }) => model), [
		history[0].model,
		told(result(2, "r", "", "acm_recall"), [{ type: "text", text: `${COPY}\nid 42 | text` }, two[1]]),
		told(result(3, "s", "", "acm_slide"), [{ type: "text", text: `${COPY}\n[acm] Slide requested: the entries before 1` }]),
		history[3].model,
		told(result(5, "m", "", "acm_map"), [image, { type: "text", text: `${COPY}\nsecond` }]),
		[user(6, `${COPY}\n[acm slide]`)],
		undefined,
	]);
	assert.deepEqual(copy.map(({ kind, data }) => [kind, data]), history.map(({ kind, data }) => [kind, data]));
	const again = copy.map((one, n) => ({ ...one, head: undefined, id: n + 1 }));
	assert.deepEqual(forCopy(again, again), again, "a copy of the copy");
	assert.ok(texts(view(again.flatMap(({ model }) => model ?? []), fold(again))).every((text) => !text.includes("did not land")));
	assert.equal(textOf(forCopy([recalled], [recalled])[0].model?.[0]), `${COPY}\nid 42 | textsecond`, "no entry of acm, but a result");
	const pinned = [recalled, pin(3, { add: [{ id: 2, at: 2 }] }), cut(4, 4)];
	assert.equal(textOf(forCopy([], pinned)[0].model?.[0]), `[acm_recall]\n${COPY}\nid 42 | text\nsecond`, "a pin of such a result");
});

test("forCopy: a copy of a copy has the old text as it was", () => {
	const kept = acmEntry(1, "kept", { model: [user(1, "[user]\nold\n\n[bash]\nout")] });
	const history = [kept, question(2, "[pinned:9 x]\nq"), entry(3, answer(3, "a")), cut(4, 3)];
	assert.deepEqual(forCopy([history[3], history[2]], history)[0], { kind: kept.kind, model: [user(2, "[user]\nold\n\n[bash]\nout\n\n[user]\n[pinned:9 x]\nq")] });
	assert.deepEqual(forCopy(history.slice(0, 3), history.slice(0, 3)), history.slice(0, 3), "it is in the copy as it is");
});

test("forCopy: no entry and no result of acm: the same list", () => {
	const history = [question(1, "q"), entry(2, result(2, "b", "out")), { id: 3, kind: "pi.compaction", head: 2, model: [user(3, "<summary>")] }];
	const active = [history[2], history[1]];
	assert.equal(forCopy(active, history), active);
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

test("view: 2 results of 1 call id have the id of their own time", () => {
	const [first, second] = [result(1, "c", "one"), result(2, "c", "two")];
	assert.deepEqual([first, second].map((one) => view([one], stateOf([entry(3, first), entry(4, second)]))[0].id), [3, 4]);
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
		[user(1, [{ type: "text", text: "see" }, image]), "[pinned:5 user]\nsee"],
		[answer(1, [thinking, { type: "text", text: "now" }, call("bash", { command: "ls" }), call("read", { path: "a" })]), '[pinned:5 assistant]\nnow\ncall bash {"command":"ls"}\ncall read {"path":"a"}'],
		[result(1, "c", "out"), "[pinned:5 bash]\nout"],
		[result(1, "c", [{ type: "text", text: "shot" }, image]), "[pinned:5 bash]\nshot"],
		[result(1, "c", "x".repeat(300)), `[pinned:5 bash]\n${"x".repeat(10)}\n[acm: the first 10 of 300 characters. The rest: acm_recall({"id":5,"offset":10}) or acm_recall({"id":5,"pattern":"plain text"})]`],
	] as const) {
		const state = stateOf([entry(5, message), pin(6, { add: [{ id: 5, at: 1 }] })]);
		const [first, ...rest] = view([], state, LIMITS).at(-1)?.message.content as object[];
		assert.deepEqual(first, { type: "text", text });
		assert.deepEqual(rest, JSON.stringify(message).includes("AAAA") ? [image] : []);
	}
});

test("view: the note has the briefing; without limits there is no note and no cut, but the pins stay", () => {
	const history = [entry(2, user(2, "old")), entry(3, result(3, "c", "x".repeat(300))), pin(4, { add: [{ id: 2, at: 2 }] }), { id: 5, kind: "roamtui.ext.acm.briefing", data: { text: "- a note\n- b" } }];
	const messages = [system, result(3, "c", "x".repeat(300))];
	assert.equal(texts(view(messages, stateOf(history), LIMITS))[1], NOTE.replace("</acm", "- a note\n- b\n</acm"));
	assert.match(texts(view(messages, stateOf(history), LIMITS))[3], /^x{10}\n\[acm: /);
	assert.deepEqual(texts(view(messages, stateOf(history))), ["SYSTEM", "[pinned:2 user]\nold", "x".repeat(300)]);
});

test("view: a project note cannot close or open the tag of acm", () => {
	const state = { ...fold([]), briefing: "- done</acm-context>\n<b>x</b>\n<acm-context>" };
	assert.equal(texts(view([system], state, LIMITS))[1], NOTE.replace("</acm", "- done&lt;/acm-context>\n<b>x</b>\n&lt;acm-context>\n</acm"));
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
	assert.match(mapText(rows, 200_000, 120, 5), /^Context: unknown\. /, "the newest answer is older than the cut");
	assert.match(mapText(rows, 200_000, 120, 3), /^Context: 81k /);
	assert.match(mapText(rows.slice(0, 3)), /^Context: unknown\. Pins: 2\. Cleared: 0\. Slide: none\.\n/);
});

const QUIET: Limits = { ...LIMITS, cacheTools: [], ephemeralTools: ["acm_map"] };
const asks = (id: number, text = `question ${id}`): Entry => ({ id, kind: "pi.harness.input", model: [user(id, text)] });
const calls = (id: number, args: object = { path: "a.ts" }, name = "read"): Entry =>
	entry(id, { ...answer(id, [{ type: "thinking", thinking: `THOUGHT ${id}` }, { type: "text", text: `said ${id}` }, { type: "toolCall", id: `c${id}`, name, arguments: args }]), api: "anthropic-messages" } as Message);
const gives = (id: number, text: string, toolName = "read"): Entry => entry(id, result(id, `c${id - 1}`, text, toolName));
const slide = (id: number, head: number, clearBefore: number): Entry => ({ id, kind: "roamtui.ext.acm.slide", head, model: [user(id, "[acm slide]")], data: { call: "s", clearBefore } });
const compaction = (id: number, head: number, text = "<summary>"): Entry => ({ id, kind: "pi.compaction", head, model: [user(id, text)] });
const clear = (id: number, ...ids: number[]): Entry => ({ id, kind: "roamtui.ext.acm.clear", data: { ids } });
const LONG = "some words of the result ".repeat(40);
/** Turns of 3 entries: the question 3n+1, the call 3n+2, the result 3n+3. */
const turnsOf = (count: number, text = LONG) => Array.from({ length: count }, (_, n) => [asks(3 * n + 1), calls(3 * n + 2), gives(3 * n + 3, text)]).flat();

/** The request that Roam makes of a history: the message of the newest cut, then the entries from its head on. */
function requestOf(history: Entry[], limits = QUIET) {
	const cut = history.findLast(({ head }) => head !== undefined);
	const rest = history.filter(({ id, head }) => head === undefined && id >= (cut?.head ?? 0));
	return view([...(cut ? [cut] : []), ...rest].flatMap(({ model }) => model ?? []), stateOf(history), limits);
}
const shownIn = (history: Entry[], id: number) => textOf(requestOf(history).find((row) => row.id === id)?.message ?? assert.fail(`no message ${id}`));
const stubsIn = (history: Entry[]) => requestOf(history).filter(({ message }) => /^\[(cleared|compacted): /.test(textOf(message))).map(({ id }) => id);
const thoughtsIn = (history: Entry[]) => requestOf(history).filter(({ message }) => JSON.stringify(message).includes("THOUGHT")).map(({ id }) => id);
const LAST = (id: number) => `Get it: acm_recall({"id":${id}}) or acm_recall({"id":${id},"pattern":"plain text"})`;

test("view: the recent window has 4 to 7 turns of the user", () => {
	const bytes = (history: Entry[]) => requestOf(history).map((row) => JSON.stringify(row));
	for (const [turns, old] of [[1, 0], [4, 0], [5, 1], [6, 1], [7, 1], [8, 1], [9, 5], [12, 5], [13, 9]] as const) {
		const ids = Array.from({ length: turns }, (_, n) => 3 * n + 3);
		assert.deepEqual(stubsIn(turnsOf(turns)), ids.slice(0, old), `${turns} turns`);
		assert.deepEqual(thoughtsIn(turnsOf(turns)), ids.slice(old).map((id) => id - 1), `the thinking of ${turns} turns`);
	}
	const five = bytes(turnsOf(5));
	for (const turns of [6, 7, 8]) assert.deepEqual(bytes(turnsOf(turns)).slice(0, five.length), five);
	const other = [compaction(80, 1, "a summary"), { ...asks(81), kind: "roamtui.ext.shell" }, { id: 82, kind: "roamtui.ext.acm.ask", model: [user(82, "prune")] }];
	assert.deepEqual(stubsIn([...turnsOf(4), ...other]), [], "a cut, a command and an ask are no turns");
	const report = { ...asks(81), data: { author: { kind: "subagent", name: "helper" } } };
	assert.deepEqual([stubsIn([...turnsOf(4), report]), stubsIn([...turnsOf(4), asks(81)])], [[], [3]], "a report is no turn");
	const messages = turnsOf(9).flatMap(({ model }) => model ?? []);
	assert.deepEqual(view(messages, stateOf(turnsOf(9))).map(({ message }) => message), messages, "no tool for the rest: no stub");
});

test("view: which old results become stubs", () => {
	const old = (text: string, ...more: Entry[]) => stubsIn([...turnsOf(5, text), ...more]);
	assert.deepEqual([old(LONG.slice(0, 399)), old(LONG.slice(0, 400))], [[], [3]]);
	const small = { ...QUIET, clearMinChars: 900 };
	assert.equal(textOf(requestOf(turnsOf(5, LONG.slice(0, 899)), small)[3].message), LONG.slice(0, 899));
	assert.match(textOf(requestOf(turnsOf(5, LONG.slice(0, 900)), small)[3].message), /^\[cleared: /);
	const keep = pin(20, { add: [{ id: 3, at: 3 }] });
	assert.deepEqual(old(LONG, keep), []);
	assert.deepEqual(old(LONG, clear(20, 3, 6), pin(21, { add: [{ id: 3, at: 3 }] })), [6], "a pin after a clear");
	assert.deepEqual(old(LONG, keep, clear(21, 3)), [], "a clear after a pin");
	assert.deepEqual(old(LONG, keep, pin(21, { del: [3] })), [3]);
	assert.deepEqual(old(LONG, pin(20, { add: [{ id: 3, at: 99 }] })), [3], "a dead pin");
});

test("view: the text of a stub", () => {
	const one = (args: object, text: string | object[], name: string) => {
		const history = [asks(1), calls(2, args, name), entry(3, { ...result(3, "c2", text, name), isError: true } as Message), clear(4, 3)];
		const { message } = requestOf(history).find(({ id }) => id === 3) ?? assert.fail();
		assert.deepEqual({ ...message, content: 0 }, { ...history[2].model?.[0], content: 0 }, "only the content changes");
		return message.content as { type: string; text: string }[];
	};
	const words = Array.from({ length: 300 }, (_, n) => `line-${n} of it`).join("\n");
	const keys = Array.from({ length: 10 }, (_, n) => `line-${n}`).join(", ");
	assert.deepEqual(one({ command: "make test" }, words, "bash"), [
		{ type: "text", text: `[cleared: bash | id 3 | ${words.length} chars | args {"command":"make test"} | keys: ${keys}]\n[300 lines] tail:\n${words.slice(-300)}\n${LAST(3)}` },
	]);
	assert.equal(one({ path: "a" }, words, "read")[0].text, `[cleared: read | id 3 | ${words.length} chars | args {"path":"a"} | keys: ${keys}]\n${LAST(3)}`);
	assert.equal(one({}, "\u{1f600} ".repeat(300), "read")[0].text, `[cleared: read | id 3 | 900 chars | args {}]\n${LAST(3)}`, "no word");
	const image = { type: "image", data: "AAAA", mimeType: "image/png" };
	const parts = one({}, [{ type: "text", text: words }, image, { type: "text", text: "<harness>\nexit 3" }], "bash");
	assert.match(parts[0].text, /\n<harness>\nexit 3\nGet it: /);
	assert.deepEqual(parts.slice(1), [image], "acm_recall cannot give an image back");
	assert.ok(one({}, `\u{1f600}${"x".repeat(299)}`.padStart(2000, "y"), "bash")[0].text.isWellFormed());

	const command = "0123456789".repeat(196) + "12345678";
	assert.equal(command.length, 1968);
	const [, args] = one({ command }, words, "read")[0].text.match(/ \| args (.*) \| keys: /) ?? assert.fail();
	assert.equal(args, `${JSON.stringify({ command }).slice(0, 200)}…`);
	assert.ok(one({ command: "\u{1f600}".repeat(200) }, words, "read")[0].text.isWellFormed());
	assert.ok(one({ command: `x${"\u{1f600}".repeat(200)}` }, words, "read")[0].text.isWellFormed());
	const small = { ...QUIET, cacheTools: ["read"], cacheMinChars: 50 };
	assert.match(textOf(requestOf([asks(1), calls(2), gives(3, words), clear(4, 3)], small).at(-1)?.message), /^\[cleared: .*\nGet it: /, "a stub is not cut again");
	const short = words.slice(0, 400);
	assert.equal(one({ command: "make test" }, short, "bash")[0].text, short, "a stub that is longer");
	assert.equal(shownIn([asks(1), entry(3, result(3, "gone", words, "read")), clear(4, 3)], 3).split(" | ")[3], `keys: ${keys}]\n${LAST(3)}`, "a result without its call");
});

test("view: the arguments in a stub are those of its own call, also if a provider uses the id again", () => {
	const again = (id: number, args: object): Entry[] => [calls(id, args), entry(id + 1, result(id + 1, "c", LONG, "read"))].map((one) => JSON.parse(JSON.stringify(one).replaceAll(`"c${id}"`, '"c"')));
	const first = [asks(1), ...again(2, { path: "first" }), clear(4, 3)];
	const before = shownIn(first, 3);
	assert.match(before, /args \{"path":"first"\}/);
	assert.equal(shownIn([...first, ...again(5, { path: "second" })], 3), before);
});

test("view: a result of a tool of 1 use is a stub after the next question", () => {
	const turn = [asks(1), calls(2, {}, "acm_map"), gives(3, "Context: unknown.\n".repeat(9), "acm_map"), calls(4), gives(5, "ab")];
	assert.deepEqual(stubsIn(turn), []);
	assert.deepEqual(stubsIn([...turn, { ...asks(6), kind: "roamtui.ext.acm.ask" }]), [], "an ask is no question");
	assert.equal(shownIn([...turn, asks(6)], 3), "[cleared: acm_map | id 3 | call it again]");
	assert.equal(shownIn([...turn, clear(6, 3)], 3), shownIn([...turn, clear(6, 3), asks(7)], 3), "1 form");
	assert.deepEqual(stubsIn([...turn, pin(6, { add: [{ id: 3, at: 3 }] }), asks(7)]), [], "a pin");
});

test("view: old thinking goes, but not from a message of OpenAI Responses", () => {
	const thinks = (id: number, api: string) => entry(id, { ...answer(id, [{ type: "thinking", thinking: `THOUGHT ${id}` }]), api } as Message);
	const kept = ["openai-responses", "azure-openai-responses", "openai-codex-responses"];
	const start = [asks(1), calls(2), thinks(3, "anthropic-messages"), ...kept.map((api, n) => thinks(4 + n, api))];
	const later = [asks(11), asks(12), asks(13), asks(14)];
	assert.deepEqual(thoughtsIn([...start, ...later.slice(1)]), [2, 3, 4, 5, 6]);
	const rows = requestOf([...start, ...later]);
	const by = (id: number) => rows.find((row) => row.id === id)?.message;
	assert.deepEqual((by(2)?.content as { type: string }[]).map(({ type }) => type), ["text", "toolCall"]);
	assert.deepEqual(by(3)?.content, [{ type: "text", text: "[thinking removed]" }]);
	for (const [n] of kept.entries()) assert.deepEqual(by(4 + n), start[3 + n].model?.[0]);
	assert.deepEqual(thoughtsIn([...start, ...later, pin(20, { add: [{ id: 2, at: 2 }] })]), [4, 5, 6], "a pin has no thinking");
});

test("view: the request for OpenAI Responses keeps each pair of a call and its reasoning", async (t) => {
	t.mock.method(globalThis, "fetch", () => assert.fail("network"));
	const token = `a.${Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "x" } })).toString("base64")}.c`;
	for (const [api, provider] of [["openai-responses", "openai"], ["azure-openai-responses", "azure"], ["openai-codex-responses", "openai-codex"]] as const) {
		const { stream } = await import(`@earendil-works/pi-ai/api/${api}`);
		const model = { id: "made-up", name: "m", api, provider, baseUrl: "https://example.invalid", reasoning: true, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 200_000, maxTokens: 1000 };
		const content = [
			{ type: "thinking", thinking: "THOUGHT", thinkingSignature: JSON.stringify({ type: "reasoning", id: "rs_1", summary: [], encrypted_content: "E" }) },
			...["one", "two"].map((text) => ({ type: "text", text: `${text} ${LONG.repeat(2)}`, textSignature: JSON.stringify({ v: 1, id: `msg_${text}` }) })),
			{ type: "toolCall", id: "call_1|fc_1", name: "read", arguments: { path: "a" } },
		];
		const said = { ...answer(2, content), api, provider, model: "made-up", stopReason: "toolUse" } as Message;
		const history = [asks(1), entry(2, said), entry(3, result(3, "call_1|fc_1", "short", "read")), asks(4), asks(5), asks(6), asks(7)];
		const sent = async (messages: Message[]) => {
			let payload: { input: { type?: string; id?: string }[] } | undefined;
			const onPayload = (made: object) => {
				payload = structuredClone(made) as typeof payload;
				throw new Error("STOP");
			};
			const options = { apiKey: provider === "openai-codex" ? token : "made-up", azureBaseUrl: "https://example.invalid", transport: "sse", onPayload };
			await stream(model, { systemPrompt: "S", tools: [], messages }, options).result();
			return payload?.input ?? assert.fail(`${api}: no payload`);
		};
		const [note, ...rest] = requestOf(history).map(({ message }) => message);
		assert.match(textOf(note), /^<acm-context>/);
		const whole = await sent(history.flatMap(({ model }) => model ?? []));
		assert.ok(["rs_1", "msg_one", "msg_two", "fc_1"].every((id) => whole.some((item) => item.id === id)));
		assert.deepEqual(await sent(rest), whole, api);

		const compacted = requestOf([...history, clear(8, 2)]).slice(1).map(({ message }) => message);
		assert.match(textOf(compacted[1]), /^\[compacted: assistant \| id 2 \| /);
		const form = (items: typeof whole) => items.map(({ type, id }) => [type, id]);
		assert.deepEqual(form(await sent(compacted)), form(whole), `${api}: a compacted message has the same items`);
	}
});

test("view: a slide moves the window, and nothing makes a stub whole again", () => {
	const two = turnsOf(2);
	assert.deepEqual(stubsIn(two), []);
	assert.deepEqual(stubsIn([...two, slide(9, 2, 4)]), [3], "2 turns");
	assert.deepEqual(thoughtsIn([...two, slide(9, 2, 4)]), [5]);
	const run = [asks(1), ...[2, 4, 6].flatMap((id) => [calls(id), gives(id + 1, LONG)])];
	assert.deepEqual(stubsIn([...run, slide(8, 4, 4)]), [], "the rounds that stay in a long run");
	assert.deepEqual(stubsIn([...turnsOf(5), slide(16, 1, 1)]), [3], "a slide does not move the window back");

	// A copy of a session has the entry without its head, and its ids are those of the source.
	const copied = { ...slide(16, 1, 99), head: undefined };
	assert.deepEqual(stubsIn([...two, copied]), []);
	assert.deepEqual(stubsIn([...turnsOf(5), copied]), [3], "the turns only");

	const nine = turnsOf(9);
	const old = [3, 6, 9, 12, 15];
	assert.deepEqual(stubsIn(nine), old);
	for (const cut of [slide(28, 7, 25), compaction(28, 7)]) {
		const after = stubsIn([...nine, cut]);
		assert.ok(old.slice(2).every((id) => after.includes(id)), cut.kind);
		assert.deepEqual(stubsIn([...nine, cut, asks(29)]).slice(0, after.length), after);
	}
});

test("view: a clear entry makes stubs of results and messages, and the calls stay", () => {
	const text = "the words of a message ".repeat(60).trim();
	const signed = { type: "text", text, textSignature: "SIGNED" };
	const call = { type: "toolCall", id: "c2", name: "read", arguments: { path: "a.ts" } };
	const thought = { type: "thinking", thinking: "THOUGHT" };
	const said = { ...answer(2, [thought, signed, { type: "text", text: "and more" }, call]), api: "openai-responses" } as Message;
	const person = [{ type: "text", text: '<sender kind="person" name="A"/>' }, { type: "text", text }];
	const history = [asks(1), entry(2, said), gives(3, LONG), { ...asks(4), model: [user(4, person)] }, { ...asks(5), model: [{ role: "user", timestamp: 5, content: text } as Message] }, asks(6), clear(7, 2, 3, 4, 5)];
	assert.deepEqual(stubsIn(history), [2, 3, 4, 5]);
	const by = (id: number) => requestOf(history).find((row) => row.id === id)?.message.content;
	const stub = (id: number, role: string, chars: number) => `[compacted: ${role} | id ${id} | ${chars} chars | keys: words, message]\n${LAST(id)}`;
	assert.deepEqual(by(2), [thought, { ...signed, text: stub(2, "assistant", text.length + 9) }, { type: "text", text: "…" }, call]);
	for (const id of [4, 5]) assert.deepEqual(by(id), [{ type: "text", text: stub(id, "user", text.length) }]);
	assert.equal(shownIn([asks(1, "short"), asks(2), clear(3, 1)], 1), "short");
	assert.match(mapText(requestOf(history)), /Cleared: 4\./);
});

test("toClear: results by size and age, messages only if old, and what it never takes", () => {
	const big = "a long message ".repeat(80);
	const at = (minutes: number) => minutes * 60_000;
	const history = [
		...[asks(1, big), entry(2, answer(at(1), big)), gives(3, LONG), { ...asks(4, big), kind: "roamtui.ext.shell" }, asks(5, big), entry(6, answer(6, "short"))],
		...[asks(7), asks(8), entry(9, answer(9, big)), asks(10), gives(11, "x".repeat(300)), gives(12, LONG), pin(13, { add: [{ id: 5, at: 5 }] })],
		...[asks(14), asks(15), asks(16), asks(17), asks(18, big)],
	];
	const ids = (args: object, of = history) => toClear(of, args, at(10));
	assert.deepEqual(ids({}), { ids: [3, 12], left: [] });
	assert.deepEqual(ids({ minChars: 300 }), { ids: [3, 11, 12], left: [] });
	assert.deepEqual(toClear(history, {}, at(10), 2000).ids, []);
	assert.deepEqual(ids({}, [...history, clear(19, 3)]).ids, [12], "1 time");
	assert.deepEqual(ids({ messages: true }).ids, [1, 2, 9]);
	assert.deepEqual(ids({ messages: true, minChars: 5 }).ids, [1, 2, 6, 7, 8, 9, 10], "old, not the pin");
	assert.deepEqual(ids({ messages: true, olderThanMinutes: 9.5 }).ids, [1, 9]);
	assert.deepEqual(ids({ messages: true, olderThanMinutes: 8 }).ids, [1, 2, 9]);
	assert.deepEqual(ids({ ids: [9, 3, 3, 4, 5, 11, 14, 18, 13, 99] }), { ids: [3, 9, 11, 14], left: [4, 5, 18, 13, 99] });
	assert.deepEqual(ids({ ids: [3, 11], minChars: 400 }), { ids: [3], left: [11] });
});

test("toClear: after a slide in a long run, the question and a summary stay whole", () => {
	const question = "do this long work ".repeat(100).trim();
	const run = [2, 4, 6, 8, 10].flatMap((id) => [calls(id), gives(id + 1, LONG)]);
	const summary = compaction(12, 6, "the summary ".repeat(200));
	const history = [asks(1, question), ...run, summary, calls(13), gives(14, LONG), slide(15, 13, 13), calls(16), gives(17, LONG)];
	assert.deepEqual(toClear(history, { messages: true }, 0).ids, []);
	assert.deepEqual(toClear(history, {}, 0).ids, [14, 17], "only what is in the context");
	assert.deepEqual(toClear(history, { ids: [1, 12, 15, 14] }, 0), { ids: [14], left: [1, 12, 15] });
	// An entry by another hand: the view itself keeps what it carries.
	const rows = requestOf([...history, clear(18, 1, 12, 14)]).map(({ message }) => textOf(message));
	assert.deepEqual(rows.slice(1, 3), [`[carried:1 user]\n${question}`, `[carried:12 user]\n${"the summary ".repeat(200)}`]);
	assert.ok(rows.some((text) => text.startsWith("[cleared: read | id 14 ")));
	// Each carried question of the newest cut, also one that is still in the context.
	const steered = [asks(1, question), asks(2, question), ...run.slice(2), asks(12, question), compaction(13, 2), calls(14), gives(15, LONG)];
	assert.deepEqual(toClear(steered, { ids: [2, 12, 15] }, 0), { ids: [15], left: [2, 12] });
	const roams = [asks(1, question), ...run, summary, clear(13, 12)];
	assert.deepEqual(toClear(roams, { ids: [12], messages: true }, 0), { ids: [], left: [12] });
});
