import { appendFileSync } from "node:fs";
import { type Context, defineFacet, plugin } from "@earendil-works/pi-roam/v1";
import { CompactionTask, defineExtension, GenerationTask, hook } from "@earendil-works/pi-roam/v1/worker";
import { defineTool, HarnessPlugins } from "@earendil-works/pi-roam/v1/worker/harness";

const wait = (ms: number, context: Context) =>
	new Promise<void>((resolve) => {
		const timer = setTimeout(resolve, ms);
		context.abortSignal?.addEventListener("abort", () => {
			clearTimeout(timer);
			resolve();
		});
	});

const slow = defineTool({
	name: "spike_slow",
	description: "Waits.",
	parameters: { type: "object", properties: { ms: { type: "number" } }, required: ["ms"], additionalProperties: false },
	direct: true,
	replay: "safe",
	execute: async (args: { ms: number }, _api: unknown, context: Context) => {
		await wait(args.ms, context);
		return { output: [{ type: "text", text: `waited ${args.ms}` }] };
	},
});

const file = process.env.ROAMTUI_REQUESTS;
const requests = hook(GenerationTask, {
	beforeRequest: ({ messages }) => {
		if (file) appendFileSync(file, `${JSON.stringify(messages)}\n`);
		return undefined;
	},
});

/** A compaction that a test can cancel. */
const compaction = hook(CompactionTask, {
	beforeCompact: async (_compaction: unknown, _api: unknown, context: Context) => {
		await wait(Number(process.env.ROAMTUI_COMPACT ?? 0), context);
		return undefined;
	},
});

export default defineFacet((_host, self) => {
	self.contribute(HarnessPlugins, [defineExtension({ name: plugin("roamtui.slow").id("tools"), tools: [slow], hooks: [requests, compaction] })]);
});
