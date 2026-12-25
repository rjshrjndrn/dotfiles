// The loop that attaches again: each state (attached, attaching) with each event (loss, no answer, refusal).
import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { stayConnected } from "../src/connection.mjs";

const refusal = Object.assign(new Error("no right"), { refused: true });

/**
 * Runs the loop. Each attach takes the next answer: "down", "refused", "cut in the read", "cut in the draw" or "good".
 * Returns the steps, up to the good connection or the error that ends the loop.
 */
async function steps(...answers) {
	const log = [];
	const done = Promise.withResolvers();
	const linkOf = (answer) => {
		const { promise, resolve } = Promise.withResolvers();
		return { answer, closed: promise, cut: resolve, close: () => log.push("close") };
	};
	const first = linkOf("good");
	const connect = async () => {
		const answer = answers.shift();
		log.push(answer);
		if (answer === "refused") throw refusal;
		if (answer === "down") throw new Error("no answer");
		return linkOf(answer);
	};
	const terminal = {
		wanted: () => new Promise(() => {}),
		lose: () => log.push("lose"),
		read: async (link) => {
			if (link.answer === "cut in the read") throw new Error("cut");
			return link;
		},
		show: async (link) => {
			log.push("show");
			if (link.answer === "cut in the draw") link.cut();
			else done.resolve();
		},
	};
	const pause = async (ms) => void log.push(ms);
	const loop = stayConnected({ link: first, connect, terminal, pause });
	assert.deepEqual(log, []);
	first.cut();
	await Promise.race([done.promise, loop]).catch((error) => log.push(error.message));
	return log;
}

const table = {
	"a loss, then a good attach": [["good"], ["lose", 250, "good", "show"]],
	"no answer: the pause doubles to 5 s, and there is no end": [
		[...Array(7).fill("down"), "good"],
		["lose", ...[250, 500, 1000, 2000, 4000, 5000, 5000].flatMap((ms) => [ms, "down", "close"]), 5000, "good", "show"],
	],
	"a loss in the read: nothing is drawn": [
		["cut in the read", "good"],
		["lose", 250, "cut in the read", "close", 500, "good", "show"],
	],
	"a loss in the draw: a new loss, with a short pause": [
		["down", "cut in the draw", "good"],
		["lose", 250, "down", "close", 500, "cut in the draw", "show", "lose", 250, "good", "show"],
	],
	"a refusal ends it": [["down", "refused"], ["lose", 250, "down", "close", 500, "refused", "no right"]],
};
for (const [name, [answers, expected]] of Object.entries(table))
	test(name, async () => assert.deepEqual(await steps(...answers), expected));

/** Runs the loop with a wanted session. `answer` as in `steps`, or "a text waits". `then`: after it, with the first link. */
async function change(answer, then = () => {}) {
	const log = [];
	const linkOf = (session) => {
		const { promise, resolve } = Promise.withResolvers();
		return { session, closed: promise, cut: resolve, close: () => log.push(`close ${session}`) };
	};
	const first = linkOf("A");
	let request = Promise.withResolvers();
	const ending = (step) => (error) => {
		request = Promise.withResolvers();
		log.push(error ? `${step}: ${error.message}` : step);
	};
	const terminal = {
		...{ wanted: () => request.promise, lose: () => log.push("lose"), show: async ({ session }) => log.push(`show ${session}`) },
		read: async (link) => {
			if (answer === "cut in the read" && link.session === "B") throw new Error("cut");
			return link;
		},
		settled() {
			if (answer === "a text waits") throw new Error("a text waits");
		},
		change: async ({ session }) => log.push(`change ${session}`),
	};
	const connect = async (session) => {
		log.push(`connect ${session}`);
		if (answer === "refused" && session === "B") throw refusal;
		return linkOf(session);
	};
	void stayConnected({ link: first, connect, terminal, pause: async () => {} });
	request.resolve({ session: "B", done: ending("done"), failed: ending("failed") });
	await turn();
	then(first);
	await turn();
	return log;
}
test("a change: the new screen first, then the old link closes; its close is no loss", async () => {
	const steps = ["connect B", "change B", "close A", "done"];
	assert.deepEqual(await change("good"), steps);
	assert.deepEqual(await change("good", (old) => old.cut()), steps);
});
for (const [answer, end] of [["refused", ["failed: no right"]], ["cut in the read", ["close B", "failed: cut"]], ["a text waits", ["close B", "failed: a text waits"]]])
	test(`a change, ${answer}: the program stays on the old session, and a later loss attaches to it`, async () => {
		assert.deepEqual(await change(answer), ["connect B", ...end]);
		assert.deepEqual(await change(answer, (old) => old.cut()), ["connect B", ...end, "lose", "connect A", "show A"]);
	});
