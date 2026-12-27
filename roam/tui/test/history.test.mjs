import assert from "node:assert/strict";
import { test } from "node:test";
import { attach } from "../src/link.mjs";
import { callAnswer } from "@earendil-works/pi-roam/v1/testing";
import { startRoam } from "./fixture.ts";
import { openTerminal, said, until } from "./terminal.mjs";

test("history: a conversation of more than 1 page comes whole and in order", async () => {
	const roam = await startRoam(["answer"]);
	const link = await attach(roam);
	let view;
	await link.onView((v) => (view = v));
	try {
		for (let i = 0; i < 55; i++) {
			await link.submit(`p${i}`, "followUp", crypto.randomUUID());
			const newest = await link.newest();
			await until("idle", () => view.entries.at(-1)?.id >= newest && view.docs["pi.live"]?.run === undefined);
		}
		const entries = await link.history();
		assert.ok(entries.length > 100, `${entries.length} entries`);
		const prompts = JSON.stringify(entries).match(/"p\d+"/g).map((p) => Number(p.slice(2, -1)));
		assert.deepEqual(prompts, Array.from({ length: 55 }, (_, i) => i));
		const [from, to] = [entries[1].id, entries.at(-2).id];
		assert.deepEqual(await link.history(from, to), entries.slice(1, -1));
	} finally {
		link.close();
		await roam.close();
	}
});

test("Up after an attach: only what a person sent, also a command, and no text of a plugin", async (t) => {
	const user = (text) => ({ role: "user", content: [{ type: "text", text }], timestamp: 1 });
	const list = [
		{ type: "write", entry: { kind: "test.write", model: [user("WRITTEN")], data: {} } },
		{ type: "input", content: "SUBMITTED", whenBusy: "followUp", entry: { kind: "test.input", data: {} } },
	];
	const roam = await startRoam([callAnswer("spike_submit", { list }), "one", "two", "three"]);
	t.after(() => roam.close());
	const link = await attach(roam);
	t.after(() => link.close());
	let view;
	await link.onView((v) => (view = v));
	for (const [text, answer] of [["my question", "two"], ["/acm-prune", "three"]]) {
		await link.submit(text, "followUp", crypto.randomUUID());
		await until(answer, () => JSON.stringify(view.entries).includes(`"${answer}"`) && view.docs["pi.live"]?.run === undefined);
	}
	const terminal = await openTerminal(link);
	t.after(() => terminal.close());
	const again = await attach(roam);
	t.after(() => again.close());
	await terminal.change(await terminal.read(again));
	assert.deepEqual(said(terminal.agent.state.messages).sort(), ["/acm-prune", "SUBMITTED", "WRITTEN", "my question"]);
	const offered = Array.from({ length: 4 }, () => {
		terminal.editor.handleInput("\x1b[A");
		terminal.editor.handleInput("\x01"); // Up goes to the older one only from the start
		return terminal.typed();
	});
	assert.deepEqual(offered, ["/acm-prune", "my question", "my question", "my question"]);
});
