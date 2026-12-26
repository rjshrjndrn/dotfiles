// Its name comes after roamtui.ext, so its hooks see what the ports made.
import { appendFileSync } from "node:fs";
import { defineFacet, plugin } from "@earendil-works/pi-roam/v1";
import { defineExtension, GenerationTask, hook, ToolTask } from "@earendil-works/pi-roam/v1/worker";
import { defineTool, HarnessPlugins } from "@earendil-works/pi-roam/v1/worker/harness";

const write = (line: object) => appendFileSync(process.env.EXT_SPY as string, `${JSON.stringify({ pid: process.pid, time: performance.now(), ...line })}\n`);
const { error } = console;
console.error = (...args: unknown[]) => {
	if (/^(roam\/ext|roamtui\.tree)/.test(String(args[0]))) write({ at: "log", text: args.join(" ") });
	error(...args);
};
const said = (args: unknown) => ({ output: [{ type: "text" as const, text: `GOT ${JSON.stringify(args)}` }] });
const text = { type: "string" };
const spy = (name: string, parameters: object, more: object = {}) =>
	defineTool({ name, description: name, direct: true, parameters, execute: async (args: unknown) => said(args), ...more } as never);

const PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
const tools = [
	spy("spy_strict", { type: "object", properties: { word: text }, required: ["word"], additionalProperties: false }),
	spy("spy_own", { type: "object", properties: { i: { type: "number" } }, required: ["i"] }),
	spy("spy_union", { anyOf: [{ type: "object", properties: { a: text } }, { type: "object", properties: { b: text } }] }),
	spy(
		"spy_repair",
		{ type: "object", properties: { list: { type: "array", items: text } }, required: ["list"] },
		{ prepareArguments: ({ words }: { words: string }) => ({ list: words.split(" ") }) },
	),
	// A result of `web_fetch`, a name of acm.json that Roam does not have.
	spy(
		"web_fetch",
		{ type: "object", properties: { chars: { type: "number" }, image: { type: "boolean" }, parts: { type: "number" } } },
		{
			execute: async ({ chars = 0, image, parts = 1 }: { chars?: number; image?: boolean; parts?: number }) => ({
				output: [
					...Array.from({ length: parts }, () => ({ type: "text", text: "0123456789".repeat(chars / 10 + 1).slice(0, chars) })),
					...(image ? [{ type: "image", data: PIXEL, mimeType: "image/png" }] : []),
				],
			}),
		},
	),
];
const hooks = [
	hook(GenerationTask, {
		beforeRequest: async ({ messages }, api, context) => {
			const agent = await api.agent(context);
			const offered = agent.tools.map(({ name, parameters }) => ({ name, parameters }));
			write({ at: "request", conversation: String(api.conversationId), messages, tools: offered });
			return undefined;
		},
	}),
	hook(ToolTask, {
		beforeTool: ({ name, arguments: args }) => {
			write({ at: "tool", name, args });
			return (args as { phase?: string }).phase === "BLOCKED" ? { block: "not now" } : undefined;
		},
	}),
];

export default defineFacet((_host, self) => {
	self.contribute(HarnessPlugins, [defineExtension({ name: plugin("roamtui.spy").id("tools"), tools, hooks })]);
});
