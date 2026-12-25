import { appendFileSync } from "node:fs";
import { type Context, defineFacet, plugin } from "@earendil-works/pi-roam/v1";
import { defineExtension, GenerationTask, hook } from "@earendil-works/pi-roam/v1/worker";
import { defineTool, HarnessPlugins } from "@earendil-works/pi-roam/v1/worker/harness";

const slow = defineTool({
	name: "spike_slow",
	description: "Waits.",
	parameters: { type: "object", properties: { ms: { type: "number" } }, required: ["ms"], additionalProperties: false },
	direct: true,
	replay: "safe",
	execute: async (args: { ms: number }, _api: unknown, context: Context) => {
		await new Promise<void>((resolve) => {
			const timer = setTimeout(resolve, args.ms);
			context.abortSignal?.addEventListener("abort", () => {
				clearTimeout(timer);
				resolve();
			});
		});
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

export default defineFacet((_host, self) => {
	self.contribute(HarnessPlugins, [defineExtension({ name: plugin("roamtui.slow").id("tools"), tools: [slow], hooks: [requests] })]);
});
