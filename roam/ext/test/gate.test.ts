// The ports and `roam/tla-gate` in 1 server: the gate sees each call as without the ports.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { callAnswer } from "@earendil-works/pi-roam/v1/testing";
import { repo } from "../../tla-gate/test/kit.ts";
import { EXT, open, textOf } from "./open.ts";

const i = "Change the code";

test("with the gate: a blocked edit, a check, then the edit", async (t) => {
	const { root, read } = repo(t);
	const edit = callAnswer("edit", { i, path: join(root, "src/a.ts"), edits: [{ oldText: "old", newText: "new" }] });
	const check = callAnswer("tlc_check", { i, path: root });
	const x = await open([edit, "blocked", check, edit, "done"], [EXT, join(EXT, "../tla-gate")]);
	try {
		await x.say("start");
		const [blocked] = await x.results();
		assert.ok(blocked.isError);
		assert.match(textOf(blocked), /has not passed since its last change\. Run tlc_check/);
		assert.equal(read("src/a.ts"), "old");

		await x.say("check it");
		const [, pass, changed] = await x.results();
		assert.match(textOf(pass), /PASS Foo/);
		assert.equal(changed.isError, false, textOf(changed));
		assert.equal(read("src/a.ts"), "new");

		const { tools } = x.requests()[0];
		for (const name of ["edit", "tlc_check"]) assert.equal(Object.keys(tools.find((tool) => tool.name === name)?.parameters.properties)[0], "i", name);
		assert.ok(x.calls().length > 0 && x.calls().every(({ args }) => !("i" in args)), "no hook gets `i`");
		assert.equal(x.log(), "");
	} finally {
		await x.close();
	}
});
