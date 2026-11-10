// Behavior: when Anthropic stops with stop_reason "refusal", pi's errorMessage
// must carry stop_details.category so refusals can be classified from session logs.
// Exercises the installed pi bundle (see ~/.pi/patches/pi-refusal-category.patch).
import { describe, expect, it } from "vitest";
import { homedir } from "node:os";

const CHUNK = `${homedir()}/.local/share/mise/installs/npm-earendil-works-pi-coding-agent/latest/node_modules/@earendil-works/pi-coding-agent/dist/bundle/chunks/anthropic-messages-BWGCKOF4.js`;

const model = {
	id: "claude-sonnet-5-5",
	name: "test",
	api: "anthropic-messages",
	provider: "anthropic",
	baseUrl: "https://api.anthropic.com",
	reasoning: false,
	input: ["text"],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 200000,
	maxTokens: 1024,
};

function sse(stopDetails: unknown): typeof fetch {
	const events = [
		["message_start", { type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", model: model.id, content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 0 } } }],
		["message_delta", { type: "message_delta", delta: { stop_reason: "refusal", stop_details: stopDetails }, usage: { output_tokens: 0 } }],
		["message_stop", { type: "message_stop" }],
	];
	const body = events.map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join("");
	return (async () => new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } })) as typeof fetch;
}

async function run(stopDetails: unknown) {
	const { stream } = await import(CHUNK);
	const s = stream(model, { messages: [{ role: "user", content: "hi", timestamp: 0 }] }, { apiKey: "sk-ant-test", fetch: sse(stopDetails) });
	return s.result();
}

describe("anthropic refusal category", () => {
	it("appends stop_details.category to errorMessage", async () => {
		const msg = await run({ type: "refusal", category: "frontier_llm", explanation: "blocked by ToS" });
		expect(msg.stopReason).toBe("error");
		expect(msg.errorMessage).toBe("blocked by ToS [refusal category: frontier_llm]");
	});

	it("keeps the default message when stop_details is absent", async () => {
		const msg = await run(null);
		expect(msg.errorMessage).toBe("The model refused to complete the request");
	});
});
