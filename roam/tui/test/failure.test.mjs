import assert from "node:assert/strict";
import { test } from "node:test";
import { attach } from "../src/link.mjs";
import { startRoam } from "./fixture.ts";
import { openTerminal, until } from "./terminal.mjs";

test("a run that fails on Roam says why, one time, with clean text", async (t) => {
	const roam = await startRoam(undefined); // a session without a model
	t.after(() => roam.close());
	const link = await attach(roam);
	t.after(() => link.close());
	const first = await openTerminal(link);
	await first.session.prompt("hello");
	await until("the notice", () => first.notices.length > 0);
	await first.session.prompt("again");
	await until("the notice of the 2nd run", () => first.notices.length > 1);
	assert.deepEqual(first.notices, Array(2).fill("The run on Roam failed: No model is configured"));
	await first.close();

	const second = await openTerminal(link);
	await second.agent.waitForIdle();
	assert.deepEqual(second.notices, []);
	const live = { runFailure: { taskId: 999, inputs: [], reason: "faulted", detail: "a\x1b]52;c;x\x07b" } };
	second.agent.see(link.main(), { entries: [], docs: { "pi.live": live } });
	await until("the notice", () => second.notices.length > 0);
	assert.deepEqual(second.notices, ["The run on Roam failed: ab"]);
	await second.close();
});
