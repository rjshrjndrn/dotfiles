// The trigger of acm on a real server: when it asks for a prune, and what the run does after that.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { type TestContext, test } from "node:test";
import { callAnswer, callsAnswer } from "@earendil-works/pi-roam/v1/testing";
import { TREE } from "../../tui/test/fixture.ts";
import { ASK } from "../src/acm-view.ts";
import { forward } from "./forward.ts";
import { EXT, open, SPAWN, textOf, until } from "./open.ts";

type Roam = Awaited<ReturnType<typeof open>>;
type Shown = Parameters<typeof textOf>[0];
/** The faux model has 128,000 tokens. A request counts 16 times its size, so LARGE is about 60 %: above the limit of acm, below that of Roam. */
const start = (t: TestContext, script: string[], plugins: string[] = [], times = 16) => open([...script, ...Array(20).fill("spare")], [...plugins, EXT, forward(t, times)]);
const bash = (command: string) => ({ tool: "bash", args: { command } });
/** acm shows each of these results whole: they have less than 10,000 characters. */
const LARGE = callsAnswer(Array(2).fill(bash("seq 1 2000")));
const work = callsAnswer([bash("echo WORK")]);
const slow = (seconds: number) => callsAnswer([bash(`sleep ${seconds}; echo SLOW`)]);
const MAP = callAnswer("acm_map", {});
/** Entry 8 is the first message of the person. */
const PIN = callAnswer("acm_pin", { ids: [8], action: "pin" });
const SLIDE = callAnswer("acm_slide", { keepMinutes: 0 });
/** The results of the present question stay, so this slide does not help. */
const SMALL = callAnswer("acm_slide", { keepMinutes: 600, keepMessages: 1 });
const PRUNE = [MAP, PIN, SLIDE];

const plain = (message: Shown) => textOf(message).replace(/<sender [^>]*\/>\n?/, "").trim();
const requestsIn = (x: Roam, key = x.link.main()) => x.requests().filter(({ conversation }) => conversation === String(key));
const lastText = async (x: Roam) => plain((await x.history()).findLast(({ kind }) => kind === "pi.assistant").model[0]);
const kinds = async (x: Roam, name: string) => (await x.history()).filter(({ kind }) => kind.endsWith(name));
const asksIn = (history: { model?: Shown[] }[]) => history.filter(({ model }) => (model?.[0] as { role?: string })?.role === "user" && plain(model?.[0]) === ASK) as { id: number; kind: string; data: { key: number } }[];
const asks = async (x: Roam, key?: string) => asksIn(await x.history(key));
const bytes = ({ messages }: { messages: Shown[] }) => messages.map((message) => JSON.stringify(message));
const slowCall = (x: Roam) => until("the slow call", () => x.calls().find(({ name, args }) => name === "bash" && args.command.startsWith("sleep")));
/** In each request a call has its result, and Roam has no work left and no error. */
function whole(x: Roam) {
	for (const { messages } of x.requests()) {
		const calls = messages.flatMap(({ role, content }) => (role === "assistant" ? content.filter(({ type }: { type: string }) => type === "toolCall").map(({ id }: { id: string }) => id) : []));
		assert.deepEqual(messages.filter(({ role }) => role === "toolResult").map(({ toolCallId }) => toolCallId), calls);
	}
	assert.equal(x.log(), "");
}
/** Runs `work` on a server and closes it. */
async function on(x: Roam, work: () => Promise<void>) {
	try {
		await work();
	} finally {
		await x.close();
	}
}

test("in a run: 1 ask; after the slide the model has the question and the pin, and goes on to its answer", async (t) => {
	const x = await start(t, ["one", LARGE, work, ...PRUNE, work, "the end"]);
	await on(x, async () => {
		await x.say("KEEP this");
		await x.say("THE QUESTION");
		const [ask, ...more] = await asks(x);
		const [, question] = await kinds(x, "pi.harness.input");
		assert.deepEqual([ask.kind, ask.data, more.length], ["roamtui.ext.acm.ask", { key: question.id }, 0]);
		assert.equal((await kinds(x, "acm.slide")).length, 1);
		assert.equal(await lastText(x), "the end");
		const all = requestsIn(x);
		assert.equal(all.length, 8, "the ask is in the run, no second run");
		const [asked, mapped, pinned, slid] = all.slice(3);
		assert.equal(plain(asked.messages.at(-1)), ASK);
		for (const [before, after] of [[all[2], asked], [asked, mapped]]) assert.deepEqual(bytes(after).slice(0, before.messages.length), bytes(before), "the ask changes no older bytes");
		assert.ok(pinned.messages.some((message) => plain(message) === ASK));
		const front = slid.messages.map(plain);
		assert.ok(front.some((text) => /^\[pinned:8 user\]\n[^]*KEEP this$/.test(text)), front.join("\n---\n").slice(0, 2000));
		assert.ok(front.some((text) => text.startsWith(`[carried:${question.id} user]`) && text.endsWith("THE QUESTION")));
		assert.ok(!front.some((text) => text.includes("\n1999\n")), "the large results left");
		whole(x);
	});
});

test("at the last answer: 1 ask, and the run goes on with it", async (t) => {
	const x = await start(t, [LARGE, "the answer", ...PRUNE, "the report"]);
	await on(x, async () => {
		await x.say("THE QUESTION");
		assert.deepEqual((await asks(x)).map(({ kind }) => kind), ["pi.user"]);
		assert.equal((await kinds(x, "acm.slide")).length, 1);
		assert.equal(await lastText(x), "the report");
		assert.equal(requestsIn(x).length, 6);
		whole(x);
	});
});

test("a slide that does not help: 1 ask and no loop", async (t) => {
	const x = await start(t, ["one", LARGE, work, MAP, PIN, SMALL, work, work, "the end"]);
	await on(x, async () => {
		await x.say("KEEP this");
		await x.say("THE QUESTION");
		assert.equal((await kinds(x, "acm.slide")).length, 1);
		assert.equal((await asks(x)).length, 1);
		assert.equal(await lastText(x), "the end");
		assert.equal(requestsIn(x).length, 9);
		whole(x);
	});
});

test("above the limit again after a good slide: a second ask, and its slide needs a new map and pin", async (t) => {
	const x = await start(t, [LARGE, work, SLIDE, ...PRUNE, work, LARGE, work, SLIDE, ...PRUNE, "the end"]);
	await on(x, async () => {
		await x.say("THE QUESTION");
		const [question] = await kinds(x, "pi.harness.input");
		const slides = await kinds(x, "acm.slide");
		assert.equal(slides.length, 2);
		assert.deepEqual((await asks(x)).map(({ data }) => data), [{ key: question.id }, { key: slides[0].id }]);
		const refused = (await x.results()).filter(({ toolName, isError }) => toolName === "acm_slide" && isError).map(textOf);
		assert.deepEqual(refused, Array(2).fill("[acm] Slide refused. Call acm_map first."));
		assert.equal(await lastText(x), "the end");
		whole(x);
	});
});

test("Stop in the prune, then a new question: an ask for it", async (t) => {
	const x = await start(t, [LARGE, work, slow(30), work, ...PRUNE, "the end"]);
	await on(x, async () => {
		const place = await x.branch();
		await place.submit("THE QUESTION", "followUp", randomUUID());
		await slowCall(x);
		await place.abort();
		assert.equal((await asks(x)).length, 1);
		await x.say("NEW");
		const [first, second] = await kinds(x, "pi.harness.input");
		assert.deepEqual((await asks(x)).map(({ data }) => data.key), [first.id, second.id]);
		assert.equal((await kinds(x, "acm.slide")).length, 1);
		assert.equal(await lastText(x), "the end");
	});
});

test("Stop withdraws the steer, and a run without a new question goes on: 1 ask for the same key", async (t) => {
	const both = callsAnswer([bash("sleep 30"), { tool: "steps_later", args: { ms: 3000 } }]);
	const x = await start(t, [LARGE, both, work, "the answer", ...PRUNE, "the end"]);
	await on(x, async () => {
		const place = await x.branch();
		await place.submit("THE QUESTION", "followUp", randomUUID());
		await slowCall(x);
		await until("the steer", async () => x.calls().some(({ name }) => name === "steps_later"));
		await place.abort();
		assert.equal((await asks(x)).length, 0, "Stop took the steer out of the queue");
		await until("the end of the next run", async () => (await lastText(x)) === "the end");
		assert.deepEqual((await asks(x)).map(({ kind }) => kind), ["pi.user"], "the id of the steer is known, so onYield asks");
		assert.equal((await kinds(x, "pi.harness.input")).length, 1);
		assert.equal((await kinds(x, "acm.slide")).length, 1);
	});
});

test("a restart after the ask: no second ask", async (t) => {
	const x = await start(t, [LARGE, work, slow(5), work, work, "the end"]);
	await on(x, async () => {
		await (await x.branch()).submit("THE QUESTION", "followUp", randomUUID());
		await slowCall(x);
		const worker = x.worker();
		process.kill(worker);
		await until("the end of the worker", () => !x.alive(worker));
		await until("the end of the run", async () => (await lastText(x)) === "the end", 60_000);
		assert.notEqual(x.worker(), worker);
		assert.equal((await asks(x)).length, 1);
	});
});

test("a subagent above the limit: no ask", async (t) => {
	const x = await start(t, [callAnswer("codemode", { code: `try { ${SPAWN} } catch { return "no other one"; }` }), LARGE, work, work, "done"]);
	await on(x, async () => {
		await x.say("THE QUESTION");
		const child = x.requests().find(({ conversation }) => conversation !== x.link.main())?.conversation as string;
		assert.equal(requestsIn(x, child as never).length, 5);
		assert.equal((await asks(x, child)).length, 0);
		assert.equal((await asks(x)).length, 1);
	});
});

test("/tree to an entry before the ask: 1 ask in the new branch, none more in the old one", async (t) => {
	const x = await start(t, ["one", LARGE, work, "the end"], [TREE]);
	const move = async (from: string, at: number) => {
		const key = await x.link.tree.move({ from, at });
		await until("the move", () => x.link.main() === key);
		return key;
	};
	await on(x, async () => {
		await x.say("KEEP this");
		const early = (await x.history()).at(-1).id;
		await x.say("THE QUESTION");
		const [main, late] = [x.link.main(), (await x.history()).at(-1).id];
		assert.equal((await asks(x)).length, 1);
		assert.notEqual(await move(main, early), main);
		await x.say("on the branch");
		await x.say("its question");
		const last = (await kinds(x, "pi.harness.input")).at(-1);
		const asked = await asks(x);
		assert.equal(asked.length, 1);
		assert.ok(asked[0].id > last.id);
		assert.equal(await move(main, late), main);
		assert.equal((await asks(x)).length, 1);
	});
});

test("a message that waits at the last answer: the ask comes in its run", async (t) => {
	const x = await start(t, [LARGE, slow(2), "the answer", work, ...PRUNE, "the end"]);
	await on(x, async () => {
		const run = x.say("THE QUESTION");
		await slowCall(x);
		await (await x.branch()).submit("NEXT", "followUp", randomUUID());
		await run;
		await until("the end", async () => (await lastText(x)) === "the end");
		const inputs = await kinds(x, "pi.harness.input");
		assert.deepEqual((await asks(x)).map(({ data }) => data?.key), inputs.map(({ id }) => id));
		const history = await x.history();
		const answer = history.findIndex(({ model }) => model?.[0]?.role === "assistant" && plain(model[0]) === "the answer");
		assert.equal(history[answer + 1].id, inputs[1].id, "no ask between the answer and the next question");
		whole(x);
	});
});

test("/acm-prune in an idle session: the model gets the ask, and the slide lands", async (t) => {
	const x = await start(t, ["one", SLIDE, ...PRUNE, "done"]);
	await on(x, async () => {
		await x.say("KEEP this");
		await x.say("/acm-prune");
		assert.equal(plain(requestsIn(x)[1].messages.at(-1)), ASK);
		assert.equal((await asks(x)).length, 0, "the history keeps what the person typed");
		assert.equal((await kinds(x, "acm.slide")).length, 1);
		assert.equal(textOf((await x.results())[0]), "[acm] Slide refused. Call acm_map first.");
		assert.equal(await lastText(x), "done");
		whole(x);
	});
});

test("an ignored ask: Roam's compaction lands, and the pin stays", async (t) => {
	const round = callsAnswer(Array(4).fill(bash("seq 1 2000")));
	const x = await start(t, [PIN, ...Array(7).fill(round), "the end"], [], 3);
	await on(x, async () => {
		await x.say("KEEP this");
		assert.equal((await asks(x)).length, 1);
		assert.ok((await kinds(x, "pi.compaction")).length >= 1);
		assert.equal((await kinds(x, "acm.slide")).length, 0);
		assert.equal(await lastText(x), "the end");
		assert.ok(requestsIn(x).at(-1)?.messages.some((message) => /^\[pinned:8 user\]\n[^]*KEEP this$/.test(textOf(message))));
		whole(x);
	});
});

test("an ignored ask, Roam's compaction, then the limit again: 1 second ask", async (t) => {
	const round = callsAnswer(Array(4).fill(bash("seq 1 2000")));
	const x = await start(t, [...Array(8).fill(round), "the end"], [], 1.5);
	await on(x, async () => {
		await x.say("THE QUESTION");
		const [question] = await kinds(x, "pi.harness.input");
		const [compaction, ...more] = await kinds(x, "pi.compaction");
		assert.equal(more.length, 0);
		const answers = (await x.history()).filter(({ id, kind }) => id > compaction.id && kind === "pi.assistant").map(({ model }) => model[0].usage.totalTokens);
		assert.ok(answers[0] < 0.4 * 128_000 && answers.length > 2, answers.join());
		const asked = await asks(x);
		assert.deepEqual(asked.map(({ data }) => data), [{ key: question.id }, { key: compaction.id }]);
		assert.ok(asked[0].id < compaction.id);
		assert.equal(await lastText(x), "the end");
		whole(x);
	});
});

test("a prune in a run of 20 minutes: the number of the hint makes the slide land, without a new map or pin", async (t) => {
	const x = await start(t, ["one", LARGE, callAnswer("steps_clock", { minutes: 20 }), MAP, PIN, callAnswer("acm_slide", {}), callAnswer("acm_slide", { keepMinutes: 10 }), work, "the end"]);
	await on(x, async () => {
		await x.say("KEEP this");
		await x.say("THE QUESTION");
		const said = (await x.results()).filter(({ toolName }) => toolName === "acm_slide").map((result) => [textOf(result), result.isError]);
		const [slide, ...more] = await kinds(x, "acm.slide");
		assert.deepEqual(said, [
			['[acm] Nothing to slide with these numbers. acm_slide({"keepMinutes":10}) removes the rounds older than 10 min.', false],
			[`[acm] Slide requested: the entries before ${slide?.head} leave the context after this round.`, false],
		]);
		assert.equal(more.length, 0);
		assert.equal((await asks(x)).length, 1);
		const [, question] = await kinds(x, "pi.harness.input");
		const front = (requestsIn(x)[7]?.messages ?? []).map(plain);
		assert.ok(front.some((text) => /^\[pinned:8 user\]\n[^]*KEEP this$/.test(text)));
		assert.ok(front.some((text) => text.startsWith(`[carried:${question.id} user]`) && text.endsWith("THE QUESTION")));
		const first = (await x.history()).find(({ id, kind }) => id > slide.id && kind === "pi.assistant");
		assert.ok(first.model[0].usage.totalTokens < 0.4 * 128_000, String(first.model[0].usage.totalTokens));
		assert.equal(await lastText(x), "the end");
		whole(x);
	});
});

test("a prune in a long run with 1 question: the results of the rounds that stay are whole", async (t) => {
	const recent = callAnswer("acm_slide", { keepMinutes: 0.1 });
	const x = await start(t, [LARGE, slow(8), work, MAP, PIN, callsAnswer([bash("seq 1 400")]), recent, "the end"]);
	await on(x, async () => {
		await x.say("THE QUESTION");
		const [slide] = await kinds(x, "acm.slide");
		const [ask] = await asks(x);
		assert.equal(slide.data.clearBefore, slide.head);
		assert.notEqual(slide.head, ask.id);
		const results = requestsIn(x).at(-1)?.messages.filter(({ role }) => role === "toolResult").map(textOf) as string[];
		assert.ok(results.some((text) => text.includes("\n399\n400")), results.join("\n---\n").slice(0, 1000));
		assert.ok(!results.some((text) => text.startsWith("[cleared")));
		whole(x);
	});
});
