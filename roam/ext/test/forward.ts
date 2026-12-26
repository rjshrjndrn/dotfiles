// A script for the faux model that goes forward also after a cut of the context.
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { EXT } from "./open.ts";

/**
 * A plugin after the spy. The faux model picks its answer by the number of answers in the request, and a cut makes that smaller.
 * So this gives it as many answers as the conversation had requests: the script goes forward. The spy has the real request.
 * `times`: how many times the size of the real request, so that the tokens of the answers go up and down with it.
 * Roam asks for a summary with no answers in the request. That gives the first line of the script, a call, so the summary comes from here.
 */
export function forward(t: TestContext, times = 0) {
	const folder = mkdtempSync(join(tmpdir(), "roam-ext-steps-"));
	t.after(() => rmSync(folder, { recursive: true }));
	const plugin = join(folder, "steps/");
	mkdirSync(plugin);
	symlinkSync(join(EXT, "../node_modules"), join(folder, "node_modules"));
	writeFileSync(join(plugin, "plugin.json"), JSON.stringify({ name: "roamtui.steps", version: "0.1.0", title: "Steps", description: "Test only." }));
	const peerDependencies = { "@earendil-works/pi-roam": "^1.11.0" };
	writeFileSync(join(plugin, "package.json"), JSON.stringify({ name: "steps", version: "0.1.0", private: true, type: "module", peerDependencies }));
	writeFileSync(join(plugin, "worker.ts"), `import { readFileSync } from "node:fs";
import { BACKGROUND_CONTEXT, contribute, defineFacet, plugin } from "@earendil-works/pi-roam/v1";
import { CompactionTask, defineExtension, GenerationTask, hook, wrapTool } from "@earendil-works/pi-roam/v1/worker";
import { defineTool, HarnessPlugins, SessionHarness } from "@earendil-works/pi-roam/v1/worker/harness";
const fill = defineTool({
	name: "steps_fill", description: "x", direct: true, parameters: { type: "object", properties: {} },
	execute: async (_args, api, context) => {
		await api.commit(async (tx) => { for (let n = 0; n < 600; n++) await tx.appendEntry(api.conversationId, { kind: "test.fill", data: {} }); }, context);
		return { output: [{ type: "text", text: "filled" }] };
	},
});
let harness;
// A message that is no question, from a plugin, also after the end of this run.
const later = defineTool({
	name: "steps_later", description: "x", direct: true, parameters: { type: "object", properties: { ms: { type: "number" } } },
	execute: async ({ ms }, { conversationId }) => {
		setTimeout(async () => (await harness.value.durable.conversation(conversationId, BACKGROUND_CONTEXT)).submit({ type: "input", content: "A NOTE", whenBusy: "followUp", entry: { kind: "test.note", data: {} } }, BACKGROUND_CONTEXT), ms);
		return { output: [{ type: "text", text: "later" }] };
	},
});
// The time goes forward for the new answers and for acm_slide. Roam has its own clock, which a plugin cannot change.
let ahead = 0;
const clock = defineTool({
	name: "steps_clock", description: "x", direct: true, parameters: { type: "object", properties: { minutes: { type: "number" } } },
	execute: async ({ minutes }) => {
		const { now } = Date;
		ahead = minutes * 60_000;
		Date.now = () => now.call(Date) + ahead;
		return { output: [{ type: "text", text: "later" }] };
	},
});
const slide = wrapTool({ name: "acm_slide" }, (base) => ({ ...base, execute: (args, api, context) => base.execute(args, { ...api, now: () => api.now() + ahead }, context) }));
const beforeRequest = ({ messages }, api) => {
	const lines = readFileSync(process.env.EXT_SPY, "utf8").trim().split("\\n").map((line) => JSON.parse(line));
	const before = lines.filter(({ at, conversation }) => at === "request" && conversation === String(api.conversationId)).length - 1;
	const { usage: _, ...answer } = { role: "assistant", content: [{ type: "text", text: "x" }], api: "faux", provider: "faux", model: "faux", stopReason: "stop", timestamp: 1 };
	const size = JSON.stringify(messages.filter(({ role }) => role !== "system")).length;
	return { messages: [...messages.filter(({ role }) => role === "system"), ...Array(before).fill(answer), { role: "user", content: "go".padEnd(${times} * size), timestamp: 1 }] };
};
const beforeCompact = () => ({ kind: "summary", summary: "THE SUMMARY" });
export default defineFacet((host, self) => { contribute(host, plugin("roamtui.steps").id("harness"), (own) => { harness = own.registry(SessionHarness); }); self.contribute(HarnessPlugins, [defineExtension({ name: plugin("roamtui.steps").id("steps"), tools: [fill, later, clock], wraps: [slide], hooks: [hook(GenerationTask, { beforeRequest }), hook(CompactionTask, { beforeCompact })] })]); });
`);
	return plugin;
}
