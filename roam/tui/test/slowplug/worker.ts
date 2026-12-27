import { appendFileSync, readFileSync } from "node:fs";
import { BACKGROUND_CONTEXT, type Context, contribute, defineFacet, plugin } from "@earendil-works/pi-roam/v1";
import { CompactionTask, defineExtension, fauxAssistantMessage, fauxProvider, GenerationTask, hook } from "@earendil-works/pi-roam/v1/worker";
import { defineTool, HarnessPlugins, SessionHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { ModelProviderCode } from "@earendil-works/pi-roam/v1/worker/providers";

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

// biome-ignore lint/suspicious/noExplicitAny: test code around the harness
let harness: any;
/** What a plugin puts in the conversation with its own entries. */
const submits = defineTool({
	name: "spike_submit",
	description: "Submits.",
	parameters: { type: "object", properties: { list: { type: "array" } }, required: ["list"] },
	direct: true,
	// biome-ignore lint/suspicious/noExplicitAny: see above
	execute: async ({ list }: any, { conversationId }: any) => {
		const conversation = await harness.value.durable.conversation(conversationId, BACKGROUND_CONTEXT);
		for (const one of list) await conversation.submit(one, BACKGROUND_CONTEXT);
		return { output: [{ type: "text", text: "submitted" }] };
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

/**
 * The faux model answers the call for a branch summary as the test wrote it in this file, and each call goes to the file
 * ".calls" beside it. The registry takes only 1 provider for a kind, so this changes the one that is there.
 */
const answers = process.env.ROAMTUI_SUMMARY;
// biome-ignore lint/suspicious/noExplicitAny: test code around a provider
function answerSummaries(entry: any) {
	if (!entry || !answers || entry.answersSummaries) return;
	const load = entry.load;
	const loaded = async () => {
		const own = await load();
		// biome-ignore lint/suspicious/noExplicitAny: see above
		const streamSimple = (model: any, context: any, options: any) => {
			const [system, last] = [context.messages[0], context.messages.at(-1)];
			if (!JSON.stringify(last ?? "").includes("summary of this conversation branch")) return own.streamSimple(model, context, options);
			const { ms = 0, hang = false, text = "SUMMARY", error } = JSON.parse(readFileSync(answers, "utf8"));
			const { cacheRetention, reasoning } = options;
			const call = { pid: process.pid, model: model.id, cacheRetention, reasoning, system: system.content, text: last.content[0].text };
			appendFileSync(`${answers}.calls`, `${JSON.stringify(call)}\n`);
			const faux = fauxProvider({ provider: model.provider });
			const failed = error && { stopReason: "error" as const, errorMessage: error };
			// It does not look at the signal, as a bad provider.
			const answer = async () => {
				await new Promise((resolve) => hang || setTimeout(resolve, ms));
				return fauxAssistantMessage(text, failed);
			};
			faux.setResponses([answer]);
			return faux.provider.streamSimple(model, context, options);
		};
		return { ...own, streamSimple };
	};
	Object.assign(entry, { load: loaded, answersSummaries: true });
}

export default defineFacet((host, self) => {
	contribute(host, plugin("roamtui.slow").id("summary"), (object) => {
		const code = object.registry(ModelProviderCode);
		const look = () => answerSummaries(code.value?.get("pi.test-model-provider.faux" as never)?.value);
		object.on(code, look);
		look();
		harness = object.registry(SessionHarness);
	});
	self.contribute(HarnessPlugins, [defineExtension({ name: plugin("roamtui.slow").id("tools"), tools: [slow, submits], hooks: [requests, compaction] })]);
});
