import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { BARE, openTerminal } from "./terminal.mjs";

const KEY = "sk-ant-false-key-for-the-leak-test";
const model = {
	...{ id: "other-model", name: "Other", reasoning: false, input: ["text"], contextWindow: 200000, maxTokens: 8192 },
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
};
const entry = { id: 1, kind: "pi.user", model: [{ role: "user", content: "SECRET WORDS", timestamp: 1 }] };
/** A Roam link with 1 old message, without a server: this test is about this machine only. */
const link = {
	...BARE,
	...{ main: () => "1", onMain() {}, branch: () => link },
	closed: new Promise(() => {}),
	...{ newest: async () => 1, submit: async () => {}, abort: async () => {}, isOpen: () => true },
	...{ onView: async (on) => on({ entries: [entry], docs: {} }), onReturned: async () => {} },
};

test("leak: no model call from this machine, with a key in the environment and a 2nd provider", async () => {
	process.env.ANTHROPIC_API_KEY = KEY;
	let calls = 0;
	const errors = [];
	const other = (api) => {
		const streamSimple = () => {
			calls++;
			throw new Error("the other provider was asked");
		};
		const provider = { name: "Other", baseUrl: "http://127.0.0.1:9/", apiKey: "k", api: "other-api", models: [model] };
		api.registerProvider("other", { ...provider, streamSimple });
		api.registerCommand("leak", {
			description: "asks each other model, as an extension that names sessions does",
			handler: async (_args, ctx) => {
				const messages = [{ role: "user", content: [{ type: "text", text: "SECRET WORDS" }], timestamp: 1 }];
				for (const provider of ["other", "anthropic", "roam"]) {
					const target = ctx.modelRegistry.getAll().find((m) => m.provider === provider);
					assert.ok(target, provider);
					await ctx.modelRegistry.complete(target, { messages }, {}).catch((e) => errors.push(e.message));
				}
			},
		});
	};
	const terminal = await openTerminal(link, [other]);
	const { session, notices } = terminal;
	const { services } = terminal.runtime;
	const target = session.modelRuntime.getAllModels("other")[0];
	const context = { messages: [{ role: "user", content: "SECRET WORDS", timestamp: 1 }] };

	assert.equal(session.messages.length, 1);
	await session.prompt("/leak");
	assert.deepEqual(notices, []);
	assert.equal(errors.length, 3);
	for (const message of errors) assert.match(message, /never calls a model/);
	for (const name of ["stream", "streamSimple", "complete", "completeSimple"])
		await assert.rejects(async () => services.modelRuntime[name](target, context), /never calls a model/, name);
	await assert.rejects(async () => session.agent.streamFunction(target, context), /never calls a model/);
	await session.setModel(target);
	assert.equal(notices.at(-1), "Not in pi-roam yet: model change");
	assert.equal(session.model.provider, "roam");
	assert.equal(calls, 0);
	assert.ok(terminal.blockedCalls() >= 3);

	const agentDir = join(terminal.dir, "agent");
	const files = existsSync(agentDir) ? readdirSync(agentDir, { recursive: true, withFileTypes: true }) : [];
	for (const file of files.filter((f) => f.isFile()))
		assert.ok(!readFileSync(join(file.parentPath, file.name), "utf8").includes(KEY), file.name);
	await terminal.close();
	delete process.env.ANTHROPIC_API_KEY;
});
