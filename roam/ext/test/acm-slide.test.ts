// acm_slide: where it cuts, and what the requests after it have.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { callAnswer, callsAnswer } from "@earendil-works/pi-roam/v1/testing";
import { TREE } from "../../tui/test/fixture.ts";
import { cutOf, noteOf } from "../src/acm-slide.ts";
import { type Entry, fold, mapText, type Message, view } from "../src/acm-view.ts";
import { EXT, open, SPAWN, textOf, until } from "./open.ts";

const MINUTE = 60_000;
const NOW = 1000 * MINUTE;
const message = (role: string, timestamp: number, content: string | object[], more = {}) =>
	({ role, timestamp, content: typeof content === "string" ? [{ type: "text", text: content }] : content, ...more }) as unknown as Message;
/** Entries by hand. `at`: minutes before NOW. */
const asks = (id: number, at = 0, text = `question ${id}`, kind = "pi.harness.input"): Entry => ({ id, kind, model: [message("user", NOW - at * MINUTE + id, text)] });
const answers = (id: number, at = 0, calls: object[] = []): Entry => ({
	...{ id, kind: "pi.assistant" },
	model: [message("assistant", NOW - at * MINUTE + id, [{ type: "text", text: `answer ${id}` }, ...calls.map((args, n) => ({ type: "toolCall", id: `c${id}-${n}`, name: "read", arguments: args }))])],
});
const result = (id: number, at = 0, toolCallId = `c${id - 1}-0`, text = `result ${id}`, toolName = "read"): Entry => ({ id, kind: "pi.tool-result", model: [message("toolResult", NOW - at * MINUTE + id, text, { toolCallId, toolName })] });
const cutBy = (kind: string, id: number, head: number, text = kind, data?: object): Entry => ({ ...asks(id, 0, text, kind), head, data });
const compaction = (id: number, head: number) => cutBy("pi.compaction", id, head);
const handoff = (id: number) => cutBy("pi.reset", id, id);
const slide = (id: number, head: number, call = "s") => cutBy("roamtui.ext.acm.slide", id, head, "[acm slide]", { call });
/** `count` rounds from `id`: an assistant entry with a call, and its result. `gap`: minutes between 2 rounds, the last one is now. */
const rounds = (id: number, count: number, gap = 0) => Array.from({ length: count }, (_, n) => [answers(id + 2 * n, (count - 1 - n) * gap, [{}]), result(id + 2 * n + 1, (count - 1 - n) * gap)]).flat();
const turns = (id: number, count: number, gap = 0) => Array.from({ length: count }, (_, n) => [asks(id + 2 * n, (count - 1 - n) * gap), answers(id + 2 * n + 1, (count - 1 - n) * gap)]).flat();

/** What the entries from the newest head marker give, as Roam makes it. */
function request(history: Entry[], limits = false) {
	const marker = history.findLast(({ head }) => head !== undefined);
	const rest = history.filter(({ id, head }) => head === undefined && id >= (marker?.head ?? 0));
	const messages = [...(marker ? [marker] : []), ...rest].flatMap(({ model }) => model ?? []);
	const state = fold(history);
	for (const [id, pin] of state.pins) pin.message = history.find((one) => one.id === id)?.model?.[0];
	return view(messages, state, limits ? { cacheTools: [], cacheMinChars: 10, previewChars: 1 } : undefined);
}
const texts = (history: Entry[]) => request(history).map(({ message }) => textOf(message).split("\n").join(" / "));
const pin = (id: number, of: Entry): Entry => ({ id, kind: "roamtui.ext.acm.pin", data: { add: [{ id: of.id, at: of.model?.[0].timestamp }] } });

test("cutOf: the oldest start of a round in both windows", () => {
	const long = [asks(1, 120), ...rounds(2, 41, 3)];
	const head = cutOf(long, NOW, {}) ?? 0;
	const cut = long.find(({ id }) => id === head);
	assert.equal(cut?.kind, "pi.assistant", "1 question and 41 rounds in 2 hours");
	assert.equal(NOW - (cut?.model?.[0].timestamp ?? 0) + head, 30 * MINUTE);

	assert.equal(cutOf(turns(1, 12), NOW, {}), 5, "12 short turns: 10 stay");
	assert.equal(cutOf(turns(1, 12), NOW, { keepMessages: 3 }), 19);
	assert.equal(cutOf(turns(1, 12, 5), NOW, {}), 11, "12 turns in 55 minutes: 30 minutes are the smaller window");
	assert.equal(cutOf(turns(1, 12, 5), NOW, { keepMinutes: 600, keepMessages: 2 }), 21);
	// A !command and an ask of acm are not a turn of the person.
	const others = turns(1, 12).flatMap((one) => (one.id === 20 ? [one, asks(20.5, 0, "Ran `x`", "roamtui.ext.shell"), asks(20.6, 0, "ASK", "roamtui.ext.acm.ask")] : [one]));
	assert.equal(cutOf(others, NOW, { keepMessages: 3 }), 19);
});

test("cutOf: never a result, never in the round in flight or after it, and only forward", () => {
	const flight = [asks(1, 90), ...rounds(2, 3), answers(8, 0, [{}, {}]), result(9, 0, "c8-0")];
	assert.equal(cutOf(flight, NOW + MINUTE, { keepMinutes: 0 }), 8);
	const slow = [asks(1, 90), answers(2, 90), asks(3, 80), answers(4, 40, [{}, {}]), result(5, 0, "c4-0")];
	assert.equal(cutOf(slow, NOW, {}), 4, "the result is in the window, its call is not: the round is in flight");
	const early = [asks(1, 90), answers(2, 90, [{}]), result(3, 20), answers(4, 10)];
	assert.equal(cutOf(early, NOW, {}), 4, "the result is in the window, its call is not");

	assert.equal(cutOf(turns(1, 3), NOW, {}), undefined, "all is in both windows");
	assert.equal(cutOf([asks(1, 90), answers(2, 90)], NOW, {}), 2);
	assert.equal(cutOf([asks(1)], NOW + MINUTE, { keepMinutes: 0 }), undefined);
	assert.equal(cutOf([], NOW, {}), undefined);

	const after = [...turns(1, 12), slide(25, 19), answers(26)];
	assert.equal(cutOf(after, NOW, {}), undefined, "a cut at 5 brings old entries back");
	assert.equal(cutOf(after, NOW, { keepMessages: 3 }), undefined, "the present head");
	assert.equal(cutOf(after, NOW, { keepMessages: 2 }), 21);
	assert.equal(cutOf([...turns(1, 3), handoff(7), answers(8), ...turns(9, 1)], NOW, {}), undefined, "a cut at 8 takes only the handoff");
	assert.equal(cutOf([...turns(1, 3), handoff(7), answers(8), ...turns(9, 1)], NOW, { keepMessages: 1 }), 9);
});

test("noteOf: the turns and the files of the entries that left", () => {
	const paths = (args: object) => Object.values(args).filter((value) => String(value).includes("/"));
	const history = [asks(1, 0, `<sender kind="person" name="S"/>first "word"\n  of ${"x".repeat(100)}`), answers(2, 0, [{ path: "a/b.ts" }, { command: "ls" }]), result(3), asks(4), answers(5, 0, [{ path: "c/d.md" }, { path: "a/b.ts" }]), asks(6)];
	assert.equal(
		noteOf(history, 6, paths),
		`[acm slide] The entries before 6 left the context. acm_recall finds them.
User turns: 1 "first \\"word\\" of ${"x".repeat(84)}" | 4 "question 4" (2)
Files: a/b.ts, c/d.md (2)`,
	);
	assert.equal(noteOf([handoff(1), answers(2)], 3, paths), "[acm slide] The entries before 3 left the context. acm_recall finds them.");
	const many = Array.from({ length: 40 }, (_, n) => [asks(2 * n + 1), answers(2 * n + 2, 0, [{ path: `f/${n}` }])]).flat();
	const [, asked, files] = noteOf(many, 99, paths).split("\n");
	assert.ok(asked.startsWith('User turns: 21 "question 21" | ') && asked.endsWith(' | 79 "question 79" (40)'), asked);
	assert.ok(files.startsWith("Files: f/20, ") && files.endsWith(", f/39 (40)"), files);
});

test("view: a cut carries the last question, and a slide the summary of Roam", () => {
	const start = [asks(1), ...rounds(2, 3)];
	assert.deepEqual(texts([...start, compaction(8, 6)]).slice(0, 3), ["[carried:1 user] / question 1", "pi.compaction", "answer 6"]);
	const both = [...start, compaction(8, 6), answers(9), slide(10, 9)];
	assert.deepEqual(texts(both), ["[carried:1 user] / question 1", "[carried:8 user] / pi.compaction", "[acm slide]", "answer 9"]);
	// Another slide replaces a slide, so it brings no new summary. The old one stays.
	const again = [...both, asks(11), answers(12), slide(13, 12)];
	assert.deepEqual(texts(again), ["[carried:1 user] / question 1", "[carried:8 user] / pi.compaction", "[carried:11 user] / question 11", "[acm slide]", "answer 12"]);
	assert.deepEqual(texts([...start, handoff(8), answers(9), answers(10), slide(11, 10)]).slice(0, 3), ["[carried:1 user] / question 1", "[carried:8 user] / pi.reset", "[acm slide]"]);
	assert.deepEqual(texts([...start, compaction(8, 1)]).filter((text) => text.includes("question 1")), ["question 1"], "the question is after the cut");
	const command = asks(3.5, 0, "Ran `x`", "roamtui.ext.shell");
	assert.deepEqual(texts([asks(1), answers(2), command, answers(4), slide(5, 4)])[0], "[carried:1 user] / question 1");
	assert.deepEqual(texts(start).filter((text) => text.includes("carried")), []);
});

test("view: a cut carries the newest 5 questions of 8000 characters or less, and the newest 2 summaries", () => {
	const carriedAt = (questions: Entry[]) => texts([...questions, answers(20), slide(21, 20)]).flatMap((text) => /^\[carried:(\d+) /.exec(text)?.[1] ?? []).map(Number);
	const sized = (...sizes: number[]) => sizes.map((size, n) => asks(n + 1, 0, "x".repeat(size)));
	assert.deepEqual(carriedAt([asks(1, 0, "THE BRIEF"), ...rounds(2, 2), ...[6, 7, 8, 9].map((id) => asks(id))]), [1, 6, 7, 8, 9], "a brief and 4 steers");
	assert.deepEqual(carriedAt(sized(1, 1, 1, 1, 1, 1)), [2, 3, 4, 5, 6]);
	for (const [sizes, ids] of [[[9000, 5], [2]], [[5, 9000], [2]], [[4000, 4000], [1, 2]], [[1, 4000, 4000], [2, 3]], [[1, 8000, 1], [3]]] as const) assert.deepEqual(carriedAt(sized(...sizes)), ids, `${sizes}`);
	const name = `<sender kind="person" name="${"A".repeat(8000)}"/>`;
	assert.deepEqual(carriedAt([asks(1), asks(2, 0, name)]), [1, 2], "Roam's tag is not a text of the person");
	const report = { ...asks(3), data: { author: { kind: "subagent", name: "helper" } } };
	assert.deepEqual(carriedAt([asks(1), report]), [1]);

	const cycles = [2, 6, 10, 14].flatMap((id) => [answers(id), compaction(id + 1, id), answers(id + 2), slide(id + 3, id + 2)]);
	const long = [asks(1), ...cycles];
	assert.deepEqual(texts(long).filter((text) => text.startsWith("[carried")), ["[carried:1 user] / question 1", "[carried:11 user] / pi.compaction", "[carried:15 user] / pi.compaction"]);
	assert.equal(JSON.stringify(request(long)), JSON.stringify(request(long)));
	const state = fold(long);
	assert.equal(JSON.stringify(view([], fold(long, state))), JSON.stringify(view([], fold(long))), "no new entry: the same bytes");
});

test("view: carried messages and pins are in id order, each 1 time, and only a cut changes them", () => {
	const start = [asks(1), answers(2, 0, [{}]), result(3), asks(4), answers(5), answers(6)];
	const first = [...start, pin(7, start[2]), pin(8, start[4]), slide(9, 6)];
	const front = ["[carried:1 user] / question 1", "[pinned:3 read] / result 3", "[carried:4 user] / question 4", "[pinned:5 assistant] / answer 5", "[acm slide]"];
	assert.deepEqual(texts(first).slice(0, 5), front);
	assert.deepEqual(texts([...first, pin(10, start[3])]).slice(0, 5), front.map((text) => text.replace("carried:4", "pinned:4")), "a pin of the same id wins");
	const later = [...first, asks(10), answers(11)];
	const bytes = (history: Entry[]) => request(history).map(({ message }) => JSON.stringify(message));
	assert.deepEqual(bytes(later).slice(0, bytes(first).length), bytes(first), "a new question changes no older byte");
	assert.deepEqual(texts([...later, slide(12, 11)]).slice(0, 5), [...front.slice(0, 4), "[carried:10 user] / question 10"]);
	// The summary is the message of the head marker, so the request has it.
	const summary = compaction(7, 6);
	assert.equal(texts([...start, summary, pin(8, summary)]).filter((text) => text.includes("pi.compaction")).length, 1);
	assert.deepEqual(request([...start, summary, pin(8, summary)]).filter(({ pin }) => pin).map(({ id }) => id), [7]);
	// Parts of a history give the same as the whole one.
	const state = fold(later.slice(0, 6));
	for (let n = 0; n < later.length; n++) fold(later.slice(n, n + 3), state);
	const ids = (of: typeof state) => view([], of).map(({ id }) => id);
	assert.deepEqual(ids(state), ids(fold(later)));
	assert.ok(ids(state).includes(4));

	const [line, ...rows] = mapText(request(first), 100, 6).split("\n");
	assert.match(line, /Pins: 2\. .* Slide: before 6\.$/);
	assert.equal(rows[2], "4 | user | [carried:4 user] question 4");
});

test("view: a request that has no slide entry for a requested slide tells it", () => {
	const REQUESTED = "[acm] Slide requested: the entries before 2 leave the context after this round.";
	const DROPPED = "[acm] This slide did not land: a newer cut came first.";
	const last = (text: string, more: Entry[] = [], tool = "acm_slide") => texts([asks(1), answers(2, 0, [{}]), result(3, 0, "c2-0", text, tool), ...more]).find((one) => one === text || one === DROPPED);
	assert.equal(last(REQUESTED), DROPPED);
	assert.equal(last(REQUESTED, [answers(4), asks(5)]), DROPPED);
	assert.equal(last(REQUESTED, [slide(4, 2, "c2-0")]), REQUESTED);
	assert.equal(last(REQUESTED, [slide(4, 2, "other")]), DROPPED);
	assert.equal(last(REQUESTED, [], "read"), REQUESTED);
	for (const text of ["[acm] Slide refused. Call acm_map first.", "[acm] Nothing to slide with these numbers."]) assert.equal(last(text), text);
	const harness = { type: "text", text: "<harness>\nexit 3\n</harness>" };
	const two = result(3, 0, "c2-0", "", "acm_slide").model?.[0] as Message;
	const shown = view([{ ...two, content: [{ type: "text", text: REQUESTED }, harness] } as Message], fold([]))[0].message;
	assert.deepEqual(shown.content, [{ type: "text", text: DROPPED }, harness], "the text of Roam stays");
});

/**
 * A plugin after the spy. The faux model picks its answer by the number of answers in the request, and a cut makes that smaller.
 * So this gives it as many answers as the conversation had requests: the script goes forward. The spy has the real request.
 * Roam asks for a summary with no answers in the request. That gives the first line of the script, a call, so the summary comes from here.
 */
function forward(t: TestContext) {
	const folder = mkdtempSync(join(tmpdir(), "roam-ext-steps-"));
	t.after(() => rmSync(folder, { recursive: true }));
	const plugin = join(folder, "steps/");
	mkdirSync(plugin);
	symlinkSync(join(EXT, "../node_modules"), join(folder, "node_modules"));
	writeFileSync(join(plugin, "plugin.json"), JSON.stringify({ name: "roamtui.steps", version: "0.1.0", title: "Steps", description: "Test only." }));
	const peerDependencies = { "@earendil-works/pi-roam": "^1.11.0" };
	writeFileSync(join(plugin, "package.json"), JSON.stringify({ name: "steps", version: "0.1.0", private: true, type: "module", peerDependencies }));
	writeFileSync(join(plugin, "worker.ts"), `import { readFileSync } from "node:fs";
import { defineFacet, plugin } from "@earendil-works/pi-roam/v1";
import { CompactionTask, defineExtension, GenerationTask, hook } from "@earendil-works/pi-roam/v1/worker";
import { defineTool, HarnessPlugins } from "@earendil-works/pi-roam/v1/worker/harness";
const fill = defineTool({
	name: "steps_fill", description: "x", direct: true, parameters: { type: "object", properties: {} },
	execute: async (_args, api, context) => {
		await api.commit(async (tx) => { for (let n = 0; n < 600; n++) await tx.appendEntry(api.conversationId, { kind: "test.fill", data: {} }); }, context);
		return { output: [{ type: "text", text: "filled" }] };
	},
});
const beforeRequest = ({ messages }, api) => {
	const lines = readFileSync(process.env.EXT_SPY, "utf8").trim().split("\\n").map((line) => JSON.parse(line));
	const before = lines.filter(({ at, conversation }) => at === "request" && conversation === String(api.conversationId)).length - 1;
	const { usage: _, ...answer } = { role: "assistant", content: [{ type: "text", text: "x" }], api: "faux", provider: "faux", model: "faux", stopReason: "stop", timestamp: 1 };
	return { messages: [...messages.filter(({ role }) => role === "system"), ...Array(before).fill(answer), { role: "user", content: "go", timestamp: 1 }] };
};
const beforeCompact = () => ({ kind: "summary", summary: "THE SUMMARY" });
export default defineFacet((_host, self) => { self.contribute(HarnessPlugins, [defineExtension({ name: plugin("roamtui.steps").id("steps"), tools: [fill], hooks: [hook(GenerationTask, { beforeRequest }), hook(CompactionTask, { beforeCompact })] })]); });
`);
	return plugin;
}
type Roam = Awaited<ReturnType<typeof open>>;
type Shown = Parameters<typeof textOf>[0];
const start = (t: TestContext, script: string[], plugins: string[] = []) => open([...script, ...Array(20).fill("spare")], [...plugins, EXT, forward(t)]);
const SLIDE = { tool: "acm_slide", args: { keepMinutes: 0 } };
const slideNow = callsAnswer([SLIDE]);
const bash = (command: string) => ({ tool: "bash", args: { command } });
const slow = (seconds: number) => bash(`sleep ${seconds}; echo SLOW`);
/** 5 rounds of about 9,000 tokens each. Roam's compaction keeps 20,000, and Roam cuts each result at 8,800 bytes. */
const LARGE = Array(5).fill(callsAnswer(Array(4).fill(bash("seq 1 3000"))));
const requestsIn = (x: Roam, key = x.link.main()) => x.requests().filter(({ conversation }) => conversation === String(key));
const kinds = async (x: Roam, name: string) => (await x.history()).filter(({ kind }) => kind.endsWith(name));
const textPart = ({ text }: { text: string }) => text;
const plain = (message: Shown) => textOf(message).replace(/<sender [^>]*\/>\n?/, "").trim();
/** The first line and the start of each message before the first answer. */
const frontOf = ({ messages }: { messages: Shown[] }) => messages.slice(0, messages.findIndex(({ role }) => role === "assistant")).map((message) => plain(message).slice(0, 60)).filter((text) => text !== "");
/** In each request, a call has 1 result after it, and a result its call. */
function wholePairs(x: Roam) {
	for (const { messages } of x.requests()) {
		const calls = messages.flatMap(({ role, content }) => (role === "assistant" ? content.filter(({ type }: { type: string }) => type === "toolCall").map(({ id }: { id: string }) => id) : []));
		const results = messages.filter(({ role }) => role === "toolResult");
		assert.deepEqual(results.map(({ toolCallId }) => toolCallId), calls);
		assert.ok(results.every((result) => !textOf(result).includes("unavailable")));
	}
}
const asked = (x: Roam) => until("the call", () => x.calls().find(({ name, args }) => name === "bash" && args.command.startsWith("sleep")));
async function during(x: Roam, text: string, work: () => Promise<unknown>) {
	const run = x.say(text);
	await asked(x);
	await work();
	await run;
}
const compact = async (x: Roam, key = x.link.main()) => {
	await x.link.branch(key).compact();
};
const cuts = async (x: Roam) => (await x.history()).filter(({ head }) => head !== undefined).map(({ kind }) => kind.split(".").at(-1));

test("acm_slide: in a run, the entries before it leave the next request, and the run goes on to its answer", async (t) => {
	const files = callAnswer("read", { path: "a/b.ts" });
	const x = await start(t, ["one", callsAnswer([bash("echo hi")]), files, slideNow, callAnswer("acm_map", {}), "the end"]);
	try {
		await x.say("first question");
		await x.say("second question");
		const history = await x.history();
		assert.equal(textOf(history.at(-1).model[0]), "the end");
		const [slide] = await kinds(x, "acm.slide");
		const [first, second] = history.filter(({ kind }) => kind === "pi.harness.input").map(({ id }) => id);
		const cut = history.find(({ id }) => id === slide.head);
		assert.equal(cut.model[0].content[0].name, "acm_slide", "the round in flight stays");
		assert.deepEqual([slide.data.call, slide.data.clearBefore], [cut.model[0].content[0].id, slide.head]);
		assert.deepEqual(await kinds(x, "acm.pin"), []);
		const results = await x.results();
		assert.equal(textOf(results.find(({ toolName }) => toolName === "acm_slide")), `[acm] Slide requested: the entries before ${slide.head} leave the context after this round.`);
		for (const result of results) assert.doesNotMatch(textOf(result), /\bslid\b/);

		const after = requestsIn(x)[4];
		const texts = after.messages.map(plain).filter((text) => text !== "");
		assert.ok(texts[0].startsWith("<acm-context>"));
		assert.deepEqual(textOf(after.messages.find((message) => plain(message).startsWith(`[carried:${second} `))), `[carried:${second} user]\n${history.find(({ id }) => id === second).model[0].content.map(textPart).join("\n")}`);
		assert.ok(texts[1].startsWith(`[carried:${first} user]`));
		assert.equal(texts[3], `[acm slide] The entries before ${slide.head} left the context. acm_recall finds them.
User turns: ${first} "first question" | ${second} "second question" (2)
Files: a/b.ts (1)`);
		assert.deepEqual(after.messages.filter(({ role }) => role === "assistant").length, 1);
		const map = textOf(results.at(-1));
		assert.ok(map.includes(`\n${second} | user | [carried:${second} user] second question\n${slide.id} | user | [acm slide] `), map);
		assert.match(map, /Pins: 0\..* Slide: before \d+\.\n/);

		const bytes = ({ messages }: { messages: Shown[] }) => messages.map((message) => JSON.stringify(message));
		await x.say("third question");
		const [before, later] = requestsIn(x).slice(-2);
		const mapAt = before.messages.findIndex(({ toolName }) => toolName === "acm_map");
		assert.equal(textOf(later.messages[mapAt]), `[cleared: acm_map | id ${results.at(-1).id} | call it again]`);
		const others = (request: { messages: Shown[] }) => bytes(request).slice(0, before.messages.length).toSpliced(mapAt, 1);
		assert.deepEqual(others(later), others(before), "a new question changes no older byte, but the map is for 1 question");
		wholePairs(x);
		assert.equal(x.log(), "");
	} finally {
		await x.close();
	}
});

test("acm_slide: a report of a subagent is no question, and a steer does not replace the brief", async (t) => {
	const spawn = { tool: "codemode", args: { code: `try { return JSON.stringify(await tools.pi__subagents__tools__spawn({ name: "helper", task: "THE TASK" })) } catch { return "no other one"; }` } };
	const older = { tool: "acm_slide", args: { keepMessages: 1, keepMinutes: 600 } };
	const x = await start(t, ["THE REPORT", callsAnswer([spawn]), callsAnswer([slow(3)]), callsAnswer([older]), slideNow, callAnswer("acm_map", {}), callAnswer("acm_map", {}), "end"]);
	try {
		await x.say("an old question");
		const text = `THE BRIEF ${"rule ".repeat(60)}never touch prod`;
		await during(x, text, async () => (await x.branch()).submit("also use tabs", "steer", crypto.randomUUID()));
		const [first, brief, ...more] = await kinds(x, "pi.harness.input");
		assert.deepEqual(more.map(({ data, model }) => [data.author.kind, plain(model[0])]).sort(), [["person", "also use tabs"], ["subagent", "THE REPORT"]]);
		const steer = more.find(({ data }) => data.author.kind === "person");
		const report = more.find(({ data }) => data.author.kind === "subagent");
		const [early, late] = await kinds(x, "acm.slide");
		assert.deepEqual([early.head, early.data.clearBefore], [steer.id, steer.id]);
		const last = requestsIn(x).at(-1) as { messages: Shown[] };
		const carried = last.messages.map(plain).filter((one) => one.startsWith("[carried"));
		assert.deepEqual(carried.map((one) => one.split("\n")[0]), [first, brief, steer].map(({ id }) => `[carried:${id} user]`));
		assert.ok(carried[1].includes("never touch prod"));
		const note = textOf(late.model[0]);
		assert.ok(/\nUser turns: .* \(3\)/.test(note) && !note.includes(`${report.id} "`) && !note.includes("THE REPORT"), note);
		const maps = (await x.results()).filter(({ toolName }) => toolName === "acm_map").map((one) => textOf(one).split(".")[0]);
		assert.equal(maps[0], "Context: unknown", "the newest answer is older than the slide");
		assert.match(maps[1], /^Context: \d+k of /);
		wholePairs(x);
		assert.equal(x.log(), "");
	} finally {
		await x.close();
	}
});

test("acm_slide: a history of more than 1 page", async (t) => {
	const x = await start(t, [callAnswer("steps_fill", {}), slideNow, "end"]);
	try {
		await x.say("THE QUESTION");
		const [question] = await kinds(x, "pi.harness.input");
		const [slide] = await kinds(x, "acm.slide");
		assert.ok(slide.head - question.id > 600);
		assert.ok(textOf(slide.model[0]).includes(`\nUser turns: ${question.id} "THE QUESTION" (1)`));
	} finally {
		await x.close();
	}
});

test("acm_slide: nothing to slide: a text and no entry", async (t) => {
	const x = await start(t, [callAnswer("acm_slide", {}), "end"]);
	try {
		await x.say("question");
		assert.deepEqual((await x.results()).map((result) => [textOf(result), result.isError]), [["[acm] Nothing to slide with these numbers.", false]]);
		assert.deepEqual(await cuts(x), []);
	} finally {
		await x.close();
	}
});

test("acm_slide: Roam's compaction in a long run carries the question, and a slide after it the summary", async (t) => {
	const x = await start(t, [...LARGE, callsAnswer([slow(3)]), callAnswer("acm_map", {}), slideNow, "end"]);
	try {
		await during(x, "THE QUESTION", () => compact(x));
		assert.deepEqual(await cuts(x), ["compaction", "slide"]);
		const [compaction] = await kinds(x, "pi.compaction");
		const [question] = await kinds(x, "pi.harness.input");
		const [, , , , , , compacted, , slid] = requestsIn(x);
		const summary = textOf(compaction.model[0]).slice(0, 30);
		assert.deepEqual(frontOf(compacted).slice(1).map((text) => text.slice(0, 30)), [`[carried:${question.id} user]\nTHE QUESTION`.slice(0, 30), summary]);
		const map = textOf((await x.results()).find(({ toolName }) => toolName === "acm_map"));
		assert.ok(map.includes(`\n${compaction.id} | user | `), "the message of the cut has its id");
		const front = frontOf(slid).slice(1);
		assert.deepEqual([front.length, front[0], front[1].split("\n")[0]], [3, `[carried:${question.id} user]\nTHE QUESTION`, `[carried:${compaction.id} user]`]);
		assert.ok(front[1].split("\n")[1].startsWith(summary.slice(0, 20)) && front[2].startsWith("[acm slide]"));
		wholePairs(x);
	} finally {
		await x.close();
	}
});

test("acm_slide: acm_recall opens each carried id, and each entry before the cut", async (t) => {
	// The script cannot know the ids, so it reads all of them. A line of the script has 10,000 characters at most.
	const read = (from: number) => callsAnswer(Array.from({ length: 100 }, (_, n) => ({ tool: "acm_recall", args: { id: from + n, limit: 300 } })));
	const x = await start(t, [...LARGE, callsAnswer([slow(3)]), slideNow, read(1), read(101), read(201), "end"]);
	try {
		await during(x, "THE QUESTION", () => compact(x));
		const history = await x.history();
		const slide = history.find(({ kind }) => kind === "roamtui.ext.acm.slide");
		const results = (await x.results()).filter(({ toolName }) => toolName === "acm_recall");
		assert.equal(results.length, 300);
		const answers = new Map(results.map((result, n) => [n + 1, textOf(result)]));
		const old = history.filter(({ id, model }) => id < slide.id && model?.length > 0);
		assert.ok(slide.id < 300 && old.filter(({ id }) => id < slide.head).length > 25);
		for (const { id, model } of old) {
			const [{ content }] = model;
			const parts = typeof content === "string" ? [{ type: "text", text: content }] : content;
			const start = parts.map((part: { type: string; text: string; name: string }) => (part.type === "toolCall" ? `call ${part.name} ` : part.text)).join("\n");
			const [first, ...rest] = (answers.get(id) as string).split("\n");
			assert.match(first, /^\[characters 0 to \d+ of \d+\]$/, `entry ${id}`);
			assert.equal(rest.join("\n").slice(0, 10), start.slice(0, 10));
		}
		const last = requestsIn(x)[7];
		const carried = last.messages.flatMap((message) => /^\[carried:(\d+) user\]\n([^]*)$/.exec(textOf(message)) ?? []);
		assert.equal(carried.length, 6, "the question and the summary");
		for (const [id, text] of [carried.slice(1, 3), carried.slice(4)]) assert.ok(answers.get(Number(id))?.endsWith(`]\n${text}`), `${id}: ${answers.get(Number(id))}`);
	} finally {
		await x.close();
	}
});

test("acm_slide: a summary that waits in the queue when acm_slide runs is carried too", async (t) => {
	const x = await start(t, [...LARGE, callsAnswer([slow(3), SLIDE]), "end"]);
	try {
		await during(x, "THE QUESTION", () => compact(x));
		assert.deepEqual(await cuts(x), ["compaction", "slide"]);
		const [compaction] = await kinds(x, "pi.compaction");
		assert.ok(frontOf(requestsIn(x).at(-1) as never).some((text) => text.startsWith(`[carried:${compaction.id} user]`)));
		wholePairs(x);
	} finally {
		await x.close();
	}
});

test("acm_slide: Roam's compaction cuts later in the same round: no slide entry, and the next request tells it", async (t) => {
	const x = await start(t, ["one", ...LARGE, callsAnswer([slow(3), { tool: "acm_slide", args: { keepMessages: 1 } }]), "end", "more"]);
	try {
		await x.say("an old question");
		await during(x, "THE QUESTION", () => compact(x));
		assert.deepEqual(await cuts(x), ["compaction"]);
		assert.match(textOf((await x.results()).at(-1)), /^\[acm\] Slide requested: /);
		await x.say("again");
		for (const { messages } of requestsIn(x).slice(-2)) assert.equal(textOf(messages.find(({ toolName }) => toolName === "acm_slide")), "[acm] This slide did not land: a newer cut came first.");
		assert.ok(frontOf(requestsIn(x).at(-1) as never)[2].includes("THE QUESTION"));
	} finally {
		await x.close();
	}
});

test("acm_slide: Roam's compaction of a subagent carries its task", async (t) => {
	const x = await start(t, [callAnswer("codemode", { code: `try { ${SPAWN.replace('"go"', '"THE TASK"')} } catch { return "no other one"; }` }), ...LARGE, callsAnswer([slow(4)]), "end"]);
	try {
		const run = x.say("question");
		const child = await until("the subagent", () => x.requests().find(({ conversation }) => conversation !== x.link.main()));
		await until("its slow call", async () => x.requests().filter(({ conversation }) => conversation === child.conversation).length === 7 && (await asked(x)));
		await compact(x, child.conversation as never);
		await run;
		const last = x.requests().filter(({ conversation }) => conversation === child.conversation).at(-1);
		const front = frontOf(last as never);
		assert.match(front[1], /^\[carried:\d+ user\]\nTHE TASK/);
		assert.equal(front.filter((text) => text.includes("THE TASK")).length, 1);
	} finally {
		await x.close();
	}
});

test("acm_slide: a slide after a handoff carries its text", async (t) => {
	const x = await start(t, [callAnswer("handoff", { text: "THE HANDOFF" }), "one", slideNow, "end"]);
	try {
		await x.say("hand it off");
		await x.say("THE QUESTION");
		const [reset] = await kinds(x, "pi.reset");
		const [first, second] = await kinds(x, "pi.harness.input");
		assert.deepEqual(frontOf(requestsIn(x).at(-1) as never).slice(1, 4), [`[carried:${first.id} user]\nhand it off`, `[carried:${reset.id} user]\nTHE HANDOFF`, `[carried:${second.id} user]\nTHE QUESTION`]);
	} finally {
		await x.close();
	}
});

test("acm_slide: a pin in the same round, 2 slides in 1 round", async (t) => {
	const pinAnd = (...more: object[]) => callsAnswer([{ tool: "acm_pin", args: { ids: [8], action: "pin" } }, ...more] as never);
	const x = await start(t, ["one", "two", pinAnd({ tool: "acm_slide", args: { keepMessages: 2 } }, SLIDE), "end"]);
	try {
		for (const text of ["KEEP this", "second", "third"]) await x.say(text);
		const [slide, last, ...more] = await kinds(x, "acm.slide");
		assert.ok(slide.head < last.head && more.length === 0);
		const inputs = await kinds(x, "pi.harness.input");
		const third = inputs[2].id;
		assert.deepEqual([slide.data.clearBefore, last.data.clearBefore], [third, last.head], "the results before the newest question that stays, else none");
		const front = frontOf(requestsIn(x).at(-1) as never);
		assert.deepEqual(front.slice(1).map((text) => text.split("\n")[0].slice(0, 14)), ["[pinned:8 user", ...inputs.slice(1).map(({ id }) => `[carried:${id} user]`.slice(0, 14)), "[acm slide] Th"]);
		assert.match(front.at(-1) as string, new RegExp(`before ${last.head} left`));
		wholePairs(x);
	} finally {
		await x.close();
	}
});

test("acm_slide: a slow call in the same round, and a steer that waits", async (t) => {
	const x = await start(t, [callsAnswer([SLIDE, slow(2)]), "end"]);
	try {
		await during(x, "THE QUESTION", async () => (await x.branch()).submit("THE STEER", "steer", crypto.randomUUID()));
		assert.deepEqual(await cuts(x), ["slide"]);
		const { messages } = requestsIn(x)[1];
		assert.deepEqual(messages.map(({ role }) => role).filter((role) => role !== "system"), ["user", "user", "user", "assistant", "toolResult", "toolResult", "user"]);
		assert.ok(plain(messages.at(-1)) === "THE STEER" && textOf(messages.at(-2)).includes("SLOW"));
		wholePairs(x);
	} finally {
		await x.close();
	}
});

test("acm_slide: Stop before the end of the round, then /tree, then a stop of the worker: the slide lands with the next message", async (t) => {
	const pin = callAnswer("acm_pin", { ids: [8], action: "pin" });
	const x = await start(t, [pin, "one", callsAnswer([SLIDE, slow(20)]), "two", "three"], [TREE]);
	try {
		await x.say("KEEP this");
		const early = (await x.history()).at(-1).id;
		const place = await x.branch();
		await place.submit("second", "followUp", crypto.randomUUID());
		await asked(x);
		await place.abort();
		await until("the end of the run", async () => (await x.history()).at(-1).kind === "pi.tool-result");
		assert.deepEqual(await cuts(x), []);
		const move = () => x.link.tree.move({ from: x.link.main(), at: early }).then((key: string) => key, (error: Error) => error);
		// A known limit: the slide waits in the queue, and `/tree` refuses until the next message.
		const busy = "PluginError: The session is busy: a message is in the queue.";
		assert.equal(String(await move()), busy);
		await new Promise((resolve) => setTimeout(resolve, 2000));
		assert.equal(String(await move()), busy);

		const worker = x.worker();
		process.kill(worker);
		await until("the end of the worker", () => !x.alive(worker));
		const settled = await until("a new worker", async () => [String(await move())].find((text) => !text.includes("it starts")));
		assert.equal(settled, busy, "a new worker keeps the queue");
		await x.say("third");
		assert.deepEqual(await cuts(x), ["slide"]);
		const front = frontOf(requestsIn(x).at(-1) as never);
		assert.deepEqual(front.slice(1).map((text) => text.replace(/\d+/, "N").split("\n")[0].slice(0, 16)), ["[pinned:N user]", "[carried:N user]", "[acm slide] The "]);
		assert.match(front[2], /second$/);
		wholePairs(x);
		assert.equal(typeof (await move()), "string", "the message made /tree free");
	} finally {
		await x.close();
	}
});

test("acm_slide: /tree to a place before the slide has no slide, and back has it", async (t) => {
	const x = await start(t, ["one", slideNow, "two", "three", "four"], [TREE]);
	const move = async (from: string, at: number) => {
		const key = await x.link.tree.move({ from, at });
		await until("the move", () => x.link.main() === key);
	};
	try {
		await x.say("first");
		const early = (await x.history()).at(-1).id;
		await x.say("second");
		const [main, late] = [x.link.main(), (await x.history()).at(-1).id];
		await move(main, early);
		await x.say("on the branch");
		assert.deepEqual(frontOf(requestsIn(x).at(-1) as never).slice(1), ["first"]);
		await move(main, late);
		await x.say("back");
		assert.deepEqual(frontOf(requestsIn(x).at(-1) as never).slice(1).map((text) => text.replace(/\d+/, "N").slice(0, 16)), ["[carried:N user]", "[carried:N user]", "[acm slide] The "]);
	} finally {
		await x.close();
	}
});
