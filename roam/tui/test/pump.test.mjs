import assert from "node:assert/strict";
import { test } from "node:test";
import { historyEnd } from "../src/mirror.mjs";
import { Pump } from "../src/pump.mjs";

const text = (t) => [{ type: "text", text: t }];
const user = (id, t) => ({ id, kind: "pi.user", model: [{ role: "user", content: text(t), timestamp: id }] });
const call = { type: "toolCall", id: "t1", name: "slow", arguments: { ms: 1 } };
const answer = (id, content) => ({
	...{ id, kind: "pi.assistant" },
	model: [{ role: "assistant", content: typeof content === "string" ? text(content) : content, stopReason: "stop" }],
});
const result = (id) => ({
	...{ id, kind: "pi.tool-result" },
	model: [{ role: "toolResult", toolCallId: "t1", toolName: "slow", content: text("done"), isError: false }],
});
const RUN = { run: { taskId: 1 } };
const view = (entries, live = {}, items = []) => ({ entries, docs: { "pi.live": live, "pi.inbox": { items } } });
const says = (partial) => ({ ...RUN, generation: { attempt: 1, message: { role: "assistant", content: text(partial) } } });
/** Events as short words: the type, then the role or the tool, then the text. */
const words = (events) =>
	events.filter((e) => e.type !== "roam_entry").map((e) => [e.type, e.message?.role ?? e.toolName, e.message?.content?.[0]?.text].filter(Boolean).join(" "));

test("pump: a prompt and its answer", () => {
	const pump = new Pump([]);
	assert.deepEqual(words(pump.read(view([user(1, "q")], RUN))), [
		...["agent_start", "turn_start", "message_start user q", "message_end user q"],
	]);
	assert.deepEqual(words(pump.read(view([user(1, "q"), answer(2, "a")]))), [
		...["message_start assistant a", "message_update assistant a", "message_end assistant a"],
		...["turn_end assistant a", "agent_end"],
	]);
	assert.equal(pump.running, false);
});
const chat = (id) => ({ id, kind: "pi.sessions.chat", data: { author: { kind: "person", person: "p", name: "Ann" }, said: "hi", mentions: [], sentAt: 1 } });
test("pump: a chat message starts no run, and does not end one", () => {
	const pump = new Pump([]);
	assert.deepEqual(words(pump.read(view([chat(1)]))), ["roam_chat custom"]);
	assert.equal(pump.running, false);
	pump.read(view([chat(1), user(2, "q")], RUN));
	assert.deepEqual(words(pump.read(view([chat(1), user(2, "q"), chat(3)], RUN))), ["roam_chat custom"]);
	assert.equal(pump.running, true);
});
test("pump: the summary of a branch starts no run, and does not end one", () => {
	const summary = (id) => ({ id, kind: "roamtui.tree.summary", data: { id: "q", summary: "S" }, model: user(id, "for the model").model });
	const pump = new Pump([]);
	assert.deepEqual(words(pump.read(view([summary(1)]))), ["roam_chat branchSummary"]);
	assert.equal(pump.running, false);
	pump.read(view([summary(1), user(2, "q")], RUN));
	assert.deepEqual(words(pump.read(view([summary(1), user(2, "q"), summary(3)], RUN))), ["roam_chat branchSummary"]);
	assert.equal(pump.running, true);
});
const data = { id: "u", command: "ls", output: "a\n", exitCode: 0, truncated: false, cancelled: false };
const shell = (id) => ({ id, kind: "roamtui.ext.shell", data, model: [{ role: "user", content: text("Ran ls") }] });
test("pump: a !command of a person starts no run", () => {
	const pump = new Pump([]);
	assert.deepEqual(words(pump.read(view([shell(1)]))), ["roam_chat bashExecution"]);
	assert.equal(pump.running, false);
});
test("pump: a chat message, a !command and the summary of a branch in 1 view: no run starts, and none ends", () => {
	const summary = (id) => ({ id, kind: "roamtui.tree.summary", data: { id: "q", summary: "S" }, model: user(id, "for the model").model });
	const all = ["roam_chat custom", "roam_chat bashExecution", "roam_chat branchSummary"];
	const pump = new Pump([]);
	const first = [chat(1), shell(2), summary(3)];
	assert.deepEqual([words(pump.read(view(first))), pump.running], [all, false]);
	pump.read(view([...first, user(4, "q")], RUN));
	const next = [...first, user(4, "q"), chat(5), shell(6), summary(7)];
	assert.deepEqual([words(pump.read(view(next, RUN))), pump.running], [all, true]);
});
test("pump: a !command that waits in the queue is not the summary of a compaction", () => {
	const pump = new Pump([]);
	const first = pump.read(view([], { ...RUN, compactions: [{ taskId: 7 }] }));
	const waits = pump.read(view([], RUN, [{ id: 8, mode: "write", entry: shell() }]));
	assert.deepEqual([...first, ...waits].filter(({ type }) => type === "roam_notice").map((event) => event.text), [START, NONE]);
});
test("pump: partial text, then the final text, is one message", () => {
	const pump = new Pump([1]);
	const events = [says("he"), says("hel")].flatMap((live) => pump.read(view([user(1, "q")], live)));
	events.push(...pump.read(view([user(1, "q"), answer(2, "hello")], RUN)));
	assert.deepEqual(words(events), [
		...["agent_start", "turn_start", "message_start assistant he", "message_update assistant he"],
		...["message_update assistant hel", "message_update assistant hello", "message_end assistant hello"],
	]);
});
test("pump: partial text is clean", () => {
	const events = new Pump([]).read(view([], says("a\x1b]52;c;x\x07b")));
	assert.equal(events.at(-1).message.content[0].text, "ab");
});
test("pump: a tool starts after its call and ends with its result", () => {
	const pump = new Pump([]);
	const first = pump.read(view([answer(2, [call])], RUN));
	assert.deepEqual(first.at(-2), { type: "tool_execution_start", toolCallId: "t1", toolName: "slow", args: { ms: 1 } });
	const second = pump.read(view([answer(2, [call]), result(3)], RUN));
	assert.deepEqual(words(second), ["tool_execution_end slow", "message_start toolResult done", "message_end toolResult done"]);
	assert.deepEqual(second[0].result.content, text("done"));
	assert.equal(second[0].isError, false);
});
test("pump: another client's run starts and ends here too", () => {
	const pump = new Pump([1]);
	assert.deepEqual(words(pump.read(view([user(1, "q")], RUN))), ["agent_start", "turn_start"]);
	assert.deepEqual(words(pump.read(view([user(1, "q")]))), ["agent_end"]);
});
test("pump: a run that fell between 2 views still has a start and an end", () => {
	const events = words(new Pump([]).read(view([user(1, "q"), answer(2, "a")])));
	assert.equal(events[0], "agent_start");
	assert.equal(events.at(-1), "agent_end");
});
test("pump: known entries and an idle view give nothing; the same view 2 times gives nothing new", () => {
	const pump = new Pump([1, 2]);
	assert.deepEqual(pump.read(view([user(1, "q"), answer(2, "a")])), []);
	pump.read(view([user(1, "q"), answer(2, "a"), user(3, "r")], RUN));
	assert.deepEqual(pump.read(view([user(1, "q"), answer(2, "a"), user(3, "r")], RUN)), []);
});
test("pump: the id of an entry comes after its last message, and before the next entry", () => {
	const events = new Pump([1]).read(view([user(1, "q"), user(2, "r"), answer(3, "a")]));
	const order = events.filter((e) => ["message_end", "roam_entry"].includes(e.type)).map((e) => e.id ?? e.message.role);
	assert.deepEqual(order, ["user", 2, "assistant", 3]);
});
test("pump: an entry without a message starts no run", () => {
	assert.deepEqual(new Pump([]).read(view([{ id: 1, kind: "x.unknown" }])), [{ type: "roam_entry", id: 1 }]);
});

/** [name, pending answers, newest entry id read, view, settled] */
const SETTLE = [
	["an answer is pending", 1, 0, view([user(1, "q")]), false],
	["the idle view is older than the entry id read", 0, 3, view([user(1, "q")]), false],
	["a run", 0, 1, view([user(1, "q")], RUN), false],
	["an inbox item", 0, 1, view([user(1, "q")], {}, [{ id: 1 }]), false],
	["a queued write: after a Stop, a summary waits for the next run", 0, 1, view([user(1, "q")], {}, [{ id: 1, mode: "write" }]), true],
	["2 equal prompts", 0, 2, view([user(1, "q"), user(2, "q")]), true],
	["a prompt that a Stop withdrew is in no entry", 0, 1, view([user(1, "other")]), true],
	["after a failed submit nothing is pending", 0, 0, view([]), true],
	["no documents yet", 0, 0, { entries: [], docs: {} }, true],
];
for (const [name, pending, newest, now, settled] of SETTLE)
	test(`settle: ${name}: ${settled ? "" : "not "}settled`, () => {
		const pump = new Pump([]);
		assert.equal(pump.start().length, 2);
		Object.assign(pump, { pending, newest });
		const last = pump.read(now).at(-1)?.type;
		assert.equal(pump.running, !settled);
		assert.equal(last === "agent_end", settled);
	});
test("settle: the same view settles when the pending answer comes", () => {
	const pump = new Pump([]);
	pump.start();
	pump.pending = 1;
	pump.read(view([user(1, "q")]));
	Object.assign(pump, { pending: 0, newest: 1 });
	assert.deepEqual(words(pump.read(view([user(1, "q")]))), ["agent_end"]);
});

test("pump: the end of a tool has the duration that Roam tells, and none without a value", () => {
	const endOf = (more) => {
		const end = result(3);
		Object.assign(end.model[0], more);
		return new Pump([]).read(view([answer(2, [call]), end], RUN)).find(({ type }) => type === "tool_execution_end");
	};
	assert.equal(endOf({ durationMs: 1234 }).durationMs, 1234);
	assert.equal("durationMs" in endOf({}), false);
});
test("history: a tool call without its result is left for the pump, so its row can end", () => {
	assert.equal(historyEnd([user(1, "q"), answer(2, [call])]), 1);
	assert.equal(historyEnd([user(1, "q"), answer(2, [call]), result(3)]), 3);
	assert.equal(historyEnd([user(1, "q"), answer(2, [call, { ...call, id: "t2" }]), result(3)]), 1);
	assert.equal(historyEnd([]), 0);
});

const failed = (taskId, reason, detail) => ({ runFailure: { taskId, inputs: [], reason, ...(detail && { detail }) } });
const broken = (id, errorMessage) => ({
	...{ id, kind: "pi.assistant" },
	model: [{ role: "assistant", content: [], stopReason: "error", errorMessage }],
});
/** [name, the views, what failure() gives for each] */
const FAILURES = [
	["no model", [view([]), view([], RUN), view([], failed(1, "no_model", "No model"))], [undefined, undefined, "No model"]],
	["one time", [view([]), view([], failed(1, "no_model", "x")), view([], failed(1, "no_model", "x"))], [undefined, "x", undefined]],
	["2 runs, the same reason", [view([]), view([], failed(1, "no_model", "x")), view([], failed(2, "no_model", "x"))], [undefined, "x", "x"]],
	["from before the attach", [view([], failed(1, "no_model", "x")), view([], RUN), view([], failed(2, "faulted", "y"))], [undefined, undefined, "y"]],
	["a Stop", [view([]), view([], failed(1, "aborted"))], [undefined, undefined]],
	["no detail", [view([]), view([], failed(1, "nothing_to_answer"))], [undefined, "nothing to answer"]],
	["a model error that shows as a message", [view([]), view([broken(1, "429")], failed(1, "model_error", "429"))], [undefined, undefined]],
	["a model error without its own message", [view([]), view([broken(1, "429")], failed(1, "model_error", "Compaction failed"))], [undefined, "Compaction failed"]],
];
for (const [name, views, want] of FAILURES)
	test(`failure: ${name}`, () => {
		const pump = new Pump([]);
		assert.deepEqual(views.map((v) => pump.failure(v)), want);
	});
const COMPACTION = { kind: "pi.compaction", model: [{ role: "user", content: "the summary" }] };
const START = "Roam compacts the conversation.";
const NONE = "A compaction on Roam ended without a summary.";
const END = "Roam compacted the conversation. The model now gets a summary of the older messages.";
/** [what, the views as [compaction tasks, newest entry, queued writes], the notices of each view] */
const COMPACTIONS = [
	["one", [[[7], 1], [[7], 1], [[], 2]], [[START], [], [END]]],
	["too fast for a view of its start", [[[], 1], [[], 2]], [[], [END]]],
	["refused, failed or stopped: Roam makes no entry", [[[7], 1], [[], 1], [[], 1]], [[START], [NONE], []]],
	["in a run: Roam queues the entry in the view of the end", [[[7], 1], [[], 1, [9]], [[], 1, [9]], [[], 2]], [[START], [], [], [END]]],
	["in a run with an older queued write: a Stop", [[[7], 1, [8]], [[], 1, [8]]], [[START], [NONE]]],
	["2 one after the other", [[[7], 1], [[8], 2]], [[START], [START, END]]],
	["one that was there at the attach", [[[7], 1]], [[START]]],
];
test("pump: a compaction of this terminal: no notice of it, but of the next one", () => {
	const pump = new Pump([]);
	pump.quiet = "next";
	const live = (taskId, trigger) => ({ entries: [], docs: { "pi.live": { compactions: [{ taskId, trigger }] } } });
	const views = [live(7, "manual"), { entries: [], docs: {} }, live(8, "manual"), { entries: [], docs: {} }];
	assert.deepEqual(views.flatMap((view) => pump.read(view)).map(({ text }) => text), [START, NONE]);
});
/** [what, the answer: "ok" or "refused", what comes before it, what comes after it, the notices] */
const OWN = [
	["cancelled, its end before the answer", "ok", ["live", "end"], [], [NONE]],
	["cancelled, its end after the answer", "ok", ["live", "live"], ["end"], [NONE]],
	["refused, its end before the answer", "refused", ["live", "end"], [], []],
	["refused, its end after the answer", "refused", ["live"], ["end"], []],
	["good", "ok", ["live", "summary"], [], [END]],
	["good, the summary after the answer", "ok", ["live"], ["summary"], [END]],
	["refused without a view, then one of another person", "refused", [], ["live"], [START]],
];
for (const [what, answer, before, after, notices] of OWN)
	test(`pump: a /compact of this terminal, ${what}`, () => {
		const pump = new Pump([]);
		const docs = { "pi.live": { compactions: [{ taskId: 7, trigger: "manual" }] } };
		const views = { live: { entries: [], docs }, end: { entries: [], docs: {} }, summary: { entries: [{ ...COMPACTION, id: 2 }], docs: {} } };
		pump.quiet = "next";
		const read = (names) => names.flatMap((name) => pump.read(views[name]));
		const events = [...read(before), ...pump.answered(answer === "ok"), ...read(after)];
		assert.deepEqual(events.filter((e) => e.type === "roam_notice").map(({ text }) => text), notices);
	});
for (const [what, views, notices] of COMPACTIONS)
	test(`pump: a compaction, ${what}: notices, no run and no message`, () => {
		const pump = new Pump([1]);
		const entry = { id: 1, kind: "pi.user", model: [] };
		const got = views.map(([tasks, newest, writes = []]) => {
			const live = tasks.length > 0 ? { compactions: tasks.map((taskId) => ({ taskId })) } : {};
			const entries = [entry, { ...COMPACTION, id: 2 }].slice(0, newest);
			return pump.read({ entries, docs: { "pi.live": live, "pi.inbox": { items: writes.map((id) => ({ id, mode: "write" })) } } }).filter((e) => e.type !== "roam_entry");
		});
		assert.deepEqual(got, notices.map((texts) => texts.map((text) => ({ type: "roam_notice", text }))));
	});
