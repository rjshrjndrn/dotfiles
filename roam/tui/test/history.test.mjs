import assert from "node:assert/strict";
import { test } from "node:test";
import { attach } from "../src/link.mjs";
import { startRoam } from "./fixture.ts";
import { until } from "./terminal.mjs";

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
