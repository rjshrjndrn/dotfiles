// The loop that attaches again: each state (attached, attaching) with each event (loss, no answer, refusal).
import assert from "node:assert/strict";
import { test } from "node:test";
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
