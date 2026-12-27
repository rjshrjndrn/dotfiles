// The trigger and the gate of acm as tables: entries in, the key of an ask or the missing tool out. No server.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { acm } from "../src/acm.ts";
import { askKey, missing } from "../src/acm-prune.ts";
import { cutOf } from "../src/acm-slide.ts";
import { type Entry, fold, isQuestion, type Limits, type Message, view } from "../src/acm-view.ts";
import { textOf } from "./open.ts";

/** pi's own text, from its source: the 2 programs ask the same. */
const source = readFileSync(new URL("../../../pi/.pi/agent/extensions/acm.ts", import.meta.url), "utf8");
const lines = source.match(/const PRUNE_PROMPT = \[\n([\s\S]*?)\n\s*\]\.join\("\\n"\)/)?.[1].match(/"(?:[^"\\]|\\.)*"/g) ?? [];
const ASK = lines.map((line) => JSON.parse(line)).join("\n");

const said = (role: string, timestamp: number, content: string | object[], more = {}) =>
	({ role, timestamp, content: typeof content === "string" ? [{ type: "text", text: content }] : content, ...more }) as unknown as Message;
const SENDER = { type: "text", text: '<sender kind="person" person="p" name="S"/>' };
const input = (id: number, text: string, author: object = { kind: "person", person: "p", name: "S" }): Entry => ({
	...{ id, kind: "pi.harness.input", data: { author } },
	model: [said("user", id, [SENDER, { type: "text", text }])],
});
const question = (id: number) => input(id, `question ${id}`);
const report = (id: number) => input(id, `report ${id}`, { kind: "subagent", conversation: "22", name: "helper", outcome: "answered" });
const answer = (id: number, totalTokens = 500, stopReason = "toolUse"): Entry => ({
	...{ id, kind: "pi.assistant" },
	model: [said("assistant", id, [{ type: "text", text: `answer ${id}` }], { usage: { totalTokens }, stopReason, api: "faux" })],
});
const result = (id: number, toolName: string, text = `result ${id}`): Entry => ({ id, kind: "pi.tool-result", model: [said("toolResult", id, text, { toolName, toolCallId: `c${id}` })] });
const ask = (id: number): Entry => ({ id, kind: "roamtui.ext.acm.ask", data: { key: "1" }, model: [said("user", id, ASK)] });
/** What Roam writes for the `continue` of `onYield`. */
const next = (id: number): Entry => ({ id, kind: "pi.user", model: [said("user", id, ASK)] });
const slide = (id: number, head: number): Entry => ({ id, kind: "roamtui.ext.acm.slide", head, data: { call: `s${id}` }, model: [said("user", id, "[acm slide]")] });
const compaction = (id: number, head: number): Entry => ({ id, kind: "pi.compaction", head, model: [said("user", id, "SUMMARY")] });
const handoff = (id: number): Entry => ({ id, kind: "pi.reset", head: id, model: [said("user", id, "HANDOFF")] });
const pin = (id: number, data: object = { add: [{ id: 1, at: 1 }] }): Entry => ({ id, kind: "roamtui.ext.acm.pin", data });

/** Each entry that asks for a prune. */
const ASKS: [string, (id: number) => Entry][] = [
	["the ask of a steer", ask],
	["the ask of onYield", next],
	["/acm-prune", (id) => input(id, "/acm-prune")],
	["/acm-prune and a space", (id) => input(id, "/acm-prune ")],
	["/acm-prune and 2 new lines", (id) => input(id, "/acm-prune\n\n")],
	["/acm-prune without a sender", (id) => ({ ...input(id, ""), model: [said("user", id, "/acm-prune")] })],
	["/acm-prune as 1 text with the sender", (id) => ({ ...input(id, ""), model: [said("user", id, `${SENDER.text}\n/acm-prune`)] })],
];

// The window has 1000 tokens, so the limit of 40 % is 400.
const WINDOW = 1000;
type Row = { name: string; history: Entry[]; usage?: number; percent?: number; key?: number };
const start = [question(1), answer(2)];
const asked = [...start, ask(3), answer(4)];
const ROWS: Row[] = [
	{ name: "below the limit", history: start, usage: 399 },
	{ name: "at the limit", history: start, usage: 400, key: 1 },
	{ name: "above the limit", history: start, key: 1 },
	{ name: "the first answer is not in the history yet", history: [question(1)], key: 1 },
	{ name: "off", history: start, percent: 0 },
	{ name: "off, and no tokens", history: start, percent: 0, usage: 0 },
	{ name: "100 percent, below", history: start, percent: 100, usage: 999 },
	{ name: "100 percent", history: start, percent: 100, usage: 1000, key: 1 },
	{ name: "an answer without a count of its tokens", history: start, usage: Number.NaN },
	{ name: "no entries", history: [] },
	{ name: "no question", history: [compaction(1, 1), answer(2)] },
	...ASKS.map(([name, entry]) => ({ name: `after ${name}`, history: [...start, entry(3), answer(4)] })),
	{ name: "a new question after the ask", history: [...asked, question(5)], key: 5 },
	{ name: "a sentence with the command is a question", history: [...asked, input(5, "/acm-prune now")], key: 5 },
	{ name: "a !command is no question", history: [...asked, { ...question(5), kind: "roamtui.ext.shell" }] },
	{ name: "a report of a subagent is no question", history: [...asked, report(5), answer(6)] },
	{ name: "a report before the ask is no question", history: [...start, report(3), answer(4)], key: 1 },

	{ name: "a slide that helped", history: [...asked, slide(5, 4), answer(6, 399)], key: 5 },
	{ name: "a slide that helped, and more answers", history: [...asked, slide(5, 4), answer(6, 100), answer(7), answer(8)], key: 5 },
	{ name: "a slide that helped, and its ask", history: [...asked, slide(5, 4), answer(6, 100), ask(7), answer(8)] },
	{ name: "a slide with a first answer at the limit", history: [...asked, slide(5, 4), answer(6, 400)] },
	{ name: "a slide that did not help, and then a small answer", history: [...asked, slide(5, 4), answer(6), answer(7, 100)] },
	{ name: "a slide without a stored answer", history: [...asked, slide(5, 4)] },
	{ name: "a slide by hand that did not help", history: [...start, slide(3, 2), answer(4)], key: 1 },
	{ name: "a slide by hand without a stored answer", history: [...start, slide(3, 2)], key: 1 },
	{ name: "a slide by hand that helped", history: [...start, slide(3, 2), answer(4, 100)], key: 3 },
	// Roam keeps the tokens of a part that Stop cut, if the provider gave them at its start.
	...["aborted", "error"].flatMap((stop) =>
		[0, 100].flatMap((tokens) => [
			{ name: `an answer of ${tokens} tokens (${stop}) is not the first answer`, history: [...asked, slide(5, 4), answer(6, tokens, stop), answer(7)] },
			{ name: `a small answer after one of ${tokens} tokens (${stop})`, history: [...asked, slide(5, 4), answer(6, tokens, stop), answer(7, 100)], key: 5 },
			{ name: `only an answer of ${tokens} tokens (${stop})`, history: [...asked, slide(5, 4), answer(6, tokens, stop)] },
		]),
	),
	{ name: "a cut answer of 500 tokens does not hide a small one", history: [...asked, slide(5, 4), answer(6, 500, "aborted"), answer(7, 100)], key: 5 },
	{ name: "an answer without tokens is not the first answer", history: [...asked, slide(5, 4), { ...answer(6), model: [said("assistant", 6, "x")] }, answer(7, 100)], key: 5 },
	{ name: "2 slides that helped", history: [...asked, slide(5, 4), answer(6, 100), ask(7), answer(8), slide(9, 8), answer(10, 100)], key: 9 },
	{ name: "the second slide did not help", history: [...asked, slide(5, 4), answer(6, 100), ask(7), answer(8), slide(9, 8), answer(10)] },
	{ name: "the second slide, by hand, did not help", history: [...asked, slide(5, 4), answer(6, 100), slide(7, 6), answer(8)], key: 5 },
	{ name: "2 slides before 1 answer", history: [...asked, slide(5, 2), slide(6, 4), answer(7, 100)], key: 6 },
	{ name: "a slide that helped before the question", history: [...asked, slide(5, 4), answer(6, 100), question(7), answer(8)], key: 7 },

	{ name: "a compaction that helped", history: [...asked, compaction(5, 4), answer(6, 399)], key: 5 },
	{ name: "a compaction that helped, and its ask", history: [...asked, compaction(5, 4), answer(6, 100), ask(7), answer(8)] },
	{ name: "a compaction with a first answer at the limit", history: [...asked, compaction(5, 4), answer(6, 400)] },
	{ name: "a compaction before an ask that waited", history: [...start, compaction(3, 2), ask(4), answer(5, 100)] },
	{ name: "a compaction without an ask before it", history: [...start, compaction(3, 2), answer(4, 100)], key: 3 },
	{ name: "a compaction that did not help, after one that helped", history: [...asked, compaction(5, 4), answer(6, 100), compaction(7, 6), answer(8)], key: 5 },
	{ name: "a slide and a compaction before 1 answer", history: [...asked, slide(5, 2), compaction(6, 4), answer(7, 100)], key: 6 },
	{ name: "a handoff that helped", history: [...asked, handoff(5), answer(6, 100)], key: 5 },
	{ name: "a reset without a message", history: [...asked, { id: 5, kind: "pi.reset", head: 5 }, answer(6, 100)], key: 5 },
];

for (const { name, history, usage = 500, percent = 40, key } of ROWS)
	test(`askKey: ${name}: ${key ? `entry ${key}` : "nothing"}`, () => {
		const state = fold(history);
		const before = structuredClone(state);
		assert.equal(askKey(state, usage, WINDOW, percent), key);
		assert.deepEqual(state, before, "it writes nothing into the state");
	});

test("askKey: a run of 1 question with 5 compactions: 1 ask for the question and 1 after each, only if it helped", () => {
	/** The entries that got an ask, if the model ignores each one. `first`: the tokens of the first answer after a compaction. */
	const asksOf = (first: number) => {
		const history = [question(1)];
		const keys: number[] = [];
		const add = (make: (id: number) => Entry) => history.push(make(history.length + 1));
		for (let round = 0; round < 6; round++) {
			if (round > 0) add((id) => compaction(id, id - 1));
			for (const tokens of [round > 0 ? first : 100, 450, 600, 800]) {
				const key = askKey(fold(history), tokens, WINDOW, 40);
				add((id) => answer(id, tokens));
				if (key) keys.push(key);
				if (key) add(ask);
			}
		}
		return { keys, cuts: history.filter(({ kind }) => kind === "pi.compaction").map(({ id }) => id) };
	};
	const { keys, cuts } = asksOf(100);
	assert.equal(cuts.length, 5);
	assert.deepEqual(keys, [1, ...cuts]);
	assert.deepEqual(asksOf(400).keys, [1], "the context stays above the limit");
});

test("askKey: 1 state for each limit, thus the state has no limit", () => {
	const state = fold([...asked, slide(5, 4), answer(6, 200)]);
	assert.deepEqual([40, 10, 21].map((percent) => askKey(state, 500, WINDOW, percent)), [5, undefined, 5]);
});

test("fold: 2 parts give the state of 1 fold, also for a new worker", () => {
	for (const { name, history } of ROWS)
		for (let at = 0; at <= history.length; at++) {
			const state = fold(history.slice(at), fold(history.slice(0, at)));
			assert.deepEqual(state, fold(history), `${name}, cut at ${at}`);
			for (const usage of [399, 500]) assert.equal(askKey(state, usage, WINDOW, 40), askKey(fold(history), usage, WINDOW, 40), `${name}, cut at ${at}`);
		}
});

const map = (id: number) => result(id, "acm_map");
const failed = (id: number): Entry => ({ ...map(id), model: [said("toolResult", id, "[acm] No map", { toolName: "acm_map", toolCallId: `c${id}`, isError: true })] });
const GATE: [string, Entry[], string?][] = [
	["no ask", start],
	["no entries", []],
	["a slide by hand, with a map", [...start, map(3), answer(4)]],
	["no map", asked, "acm_map"],
	["another tool", [...asked, result(5, "bash", "acm_map")], "acm_map"],
	["a pin and no map", [...asked, pin(5)], "acm_map"],
	["a map before the ask", [...start, map(2.5), ask(3), answer(4)], "acm_map"],
	["a map that failed", [...asked, failed(5), pin(6)], "acm_map"],
	["a map that failed, then a good one", [...asked, failed(5), map(6), pin(7)]],
	["a map and no pin", [...asked, map(5)], "acm_pin"],
	["a pin before the ask", [...start, pin(2.5), ask(3), map(4)], "acm_pin"],
	["only an unpin", [...asked, map(5), pin(6, { del: [1] })], "acm_pin"],
	["a map and a pin", [...asked, map(5), pin(6)]],
	["a pin, then a map", [...asked, pin(5), map(6)]],
	["an unpin and a pin", [...asked, map(5), pin(6, { del: [1] }), pin(7)]],
	["a slide after the ask", [...asked, map(5), pin(6), slide(7, 4), answer(8)]],
	["a slide after the ask, in a copy of the session without its pin entries", [...asked, map(5), slide(7, 4), answer(8)]],
	["a second ask", [...asked, map(5), pin(6), slide(7, 4), answer(8, 100), ask(9)], "acm_map"],
	["a second ask, before a slide", [...asked, map(5), pin(6), input(7, "/acm-prune")], "acm_map"],
	["a compaction of Roam is no slide", [...asked, compaction(5, 4)], "acm_map"],
	["a new question, without a slide", [...asked, question(5)], "acm_map"],
	...ASKS.flatMap(([name, entry]): [string, Entry[], string?][] => [
		[`${name}, no map`, [...start, entry(3), answer(4)], "acm_map"],
		[`${name}, a map and a pin`, [...start, entry(3), answer(4), map(5), pin(6)]],
	]),
];
for (const [name, history, tool] of GATE) test(`missing: ${name}: ${tool ?? "nothing"}`, () => assert.equal(missing(history), tool));

test("an ask is no question: no turn of the cut, of the state or of the slide", () => {
	assert.equal(isQuestion(question(1)), true);
	assert.equal(isQuestion(input(1, "/acm-prune now")), true);
	for (const [name, entry] of ASKS) {
		assert.equal(isQuestion(entry(5)), false, name);
		const history = [...start, question(3), answer(4), entry(5), answer(6)];
		assert.deepEqual([fold(history).latest.at(-1)?.id, fold(history).questions], [3, [1, 3]], name);
		assert.equal(cutOf(history, 0, { keepMinutes: 1, keepMessages: 1 }), 3, name);
	}
});

const LIMITS: Limits = { cacheTools: [], cacheMinChars: 10, previewChars: 1, ephemeralTools: ["acm_map"], clearMinChars: 400 };
const request = (history: Entry[]) => view(history.flatMap(({ model }) => model ?? []), fold(history), LIMITS);
const shown = (history: Entry[], id: number) => textOf(request(history).find((row) => row.id === id)?.message).replace(/<sender [^>]*\/>/, "").trim();

test("view: the message /acm-prune is pi's text", () => {
	assert.ok(ASK.startsWith("Compact this session now.") && ASK.endsWith("resume it."), "pi's source has the text");
	for (const [name, entry] of ASKS) {
		const history = [...start, entry(3)];
		assert.equal(shown(history, 3), ASK, name);
		assert.equal(JSON.stringify(request(history)), JSON.stringify(request(history)), `${name}: equal bytes`);
		const later = request([...history, answer(4), map(5)]);
		assert.equal(JSON.stringify(later.slice(0, -2)), JSON.stringify(request(history)), `${name}: a new entry changes no older bytes`);
	}
	assert.equal(shown([input(1, "/acm-prune now")], 1), "/acm-prune now");
	assert.equal(shown([...start, result(3, "bash", "/acm-prune")], 3), "/acm-prune", "only a message of the user");
});

test("view: an ask moves no border, and the map after the last question stays whole", () => {
	const long = "x ".repeat(250);
	// The 9th turn of the user would move the border.
	const turns = Array.from({ length: 8 }, (_, n) => [question(3 * n + 1), answer(3 * n + 2), result(3 * n + 3, "bash", long)]).flat();
	const before = [...turns, result(25, "acm_map", long)];
	const whole = (history: Entry[]) => request(history).filter(({ message }) => textOf(message) === long).map(({ id }) => id);
	assert.deepEqual(whole(before), [6, 9, 12, 15, 18, 21, 24, 25]);
	for (const [name, entry] of ASKS) assert.deepEqual(whole([...before, entry(26)]), [6, 9, 12, 15, 18, 21, 24, 25], name);
});

/** The 2 hooks with a history by hand. `open`: how the hook finds the main conversation. */
function hooksWith(history: Entry[], { main = "1", fault, submitted }: { main?: string; fault?: "open" | "read" | "submit"; submitted?: object[] } = {}) {
	const reads: [number, number][] = [];
	const no = (what: string) => {
		if (fault === what) throw new Error(`no ${what}`);
	};
	const conversation = { submit: async (input: object) => (no("submit"), submitted?.push(input)) };
	const open = async () => (no("open"), { main, durable: { conversation: async () => conversation } });
	const api = {
		conversationId: "1",
		agent: async () => ({ tools: [], model: { provider: "p", modelId: "m" } }),
		models: { getModel: () => ({ contextWindow: WINDOW }) },
		entry: async (id: number) => history.find((one) => one.id === id),
		entries: async ({ minEntryId }: { minEntryId: number }, limit: number) => {
			no("read");
			const items = history.filter(({ id }) => id >= minEntryId).slice(0, limit);
			reads.push([minEntryId, items.length]);
			return { items, next: items.length === limit ? "more" : undefined };
		},
	};
	const port = acm("roamtui.ext.acm", { name: "acm_recall" } as never, LIMITS, undefined, open as never);
	const hooks = Object.assign({}, ...(port.hooks ?? []).map(({ handlers }) => handlers));
	const call = (name: string) => (tokens = 500, calls = true) => {
		const content = calls ? [{ type: "toolCall", id: "c", name: "bash", arguments: {} }] : [{ type: "text", text: "x" }];
		return hooks[name](said("assistant", 99, content, { usage: { totalTokens: tokens }, stopReason: calls ? "toolUse" : "stop" }), api, {});
	};
	return { reads, after: call("afterResponse"), end: call("onYield") as (tokens?: number, calls?: boolean) => Promise<unknown>, request: () => hooks.beforeRequest({ messages: [] }, api, {}) };
}

test("the hooks: a steer in a run, a continue at its end, and only in the main conversation", async () => {
	const submitted: object[] = [];
	const { after, end } = hooksWith(start, { submitted });
	await after(399);
	await after(500, false);
	assert.deepEqual(submitted, []);
	await after();
	await after();
	const steer = { type: "input", content: ASK, whenBusy: "steer", whenIdle: "reject", requestId: "prune-1", entry: { kind: "roamtui.ext.acm.ask", data: { key: 1 } } };
	assert.deepEqual(submitted, [steer, steer], "the id makes 1 ask of both");
	assert.deepEqual(await end(), { kind: "continue", continue: ASK }, "Roam did not store the steer: onYield asks");
	assert.equal(await end(399), undefined);
	assert.equal(await hooksWith(asked).end(), undefined);
	const other = hooksWith(start, { main: "2", submitted });
	await other.after();
	assert.equal(await other.end(), undefined);
	assert.equal(submitted.length, 2);
});

test("the hooks read only the new entries", async () => {
	const history = [...start, ...Array.from({ length: 5000 }, (_, n): Entry => ({ id: n + 3, kind: "test.fill", data: {} }))];
	const { reads, after, end, request } = hooksWith(history);
	await request();
	reads.length = 0;
	history.push(answer(5003));
	await after();
	await end();
	assert.deepEqual(reads, [[5003, 1], [5004, 0]]);
});

test("a fault in the hooks: no ask, no error to Roam, and the next hook reads all again", async () => {
	for (const fault of ["open", "read"] as const) {
		const submitted: object[] = [];
		const { after, end } = hooksWith(start, { fault, submitted });
		assert.equal(await after(), undefined, fault);
		assert.equal(await end(), undefined, fault);
		assert.deepEqual(submitted, [], fault);
	}
	const { after, reads, request } = hooksWith(start, { fault: "submit" });
	assert.equal(await after(), undefined);
	await request();
	assert.deepEqual(reads.map(([from]) => from), [1, 1]);
});

test("autoPrunePercent: 0 to 100, or none", () => {
	const port = (autoPrunePercent?: unknown) => () => acm("test", { name: "acm_recall" } as never, { ...LIMITS, autoPrunePercent } as Limits);
	for (const good of [undefined, 0, 40, 100]) assert.doesNotThrow(port(good), String(good));
	for (const bad of [-1, 101, Number.NaN, "40", null]) assert.throws(port(bad), /^Error: acm\.json needs/, String(bad));
});
