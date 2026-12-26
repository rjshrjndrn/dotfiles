// prediction: the model writes the likely next message at the end of its answer.
import assert from "node:assert/strict";
import { test } from "node:test";
import { callAnswer } from "@earendil-works/pi-roam/v1/testing";
import { NEXT_RULE } from "../../../pi/.pi/agent/omp-lib/prediction.ts";
import { requestsOf } from "../../tui/test/fixture.ts";
import { open, SPAWN } from "./open.ts";

test("prediction: the main conversation has the rule 1 time, the same in each request; a subagent does not have it", async (t) => {
	const x = await open([callAnswer("codemode", { code: SPAWN }), "ONE <next>go on</next>", "TWO"]);
	t.after(() => x.close());
	await x.say("start");
	await x.say("again");
	const rule = JSON.stringify(NEXT_RULE.trim()).slice(1, -1);
	const times = requestsOf(x.roam).map((request: string) => request.split(rule).length - 1);
	assert.deepEqual([...new Set(times)].sort(), [0, 1], "a request of the subagent, and those of the main conversation");
	assert.ok(times.filter((n: number) => n === 1).length >= 3 && times.at(-1) === 1);
	assert.ok(x.log() === "", x.log());
});
