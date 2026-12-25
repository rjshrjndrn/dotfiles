import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { Socket } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { attach } from "../src/link.mjs";
import { startRoam } from "./fixture.ts";
import { BARE, openTerminal, until } from "./terminal.mjs";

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

/** Enter on a text; it ends with the action. */
const enter = (terminal, text) => {
	terminal.editor.onSubmit = () => {};
	return terminal.editor.onSubmit(text);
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

test("leak: /model with real providers and false keys connects to Roam only, and lists all of their models", async () => {
	const roam = await startRoam(["ONE"]);
	const local = { baseUrl: "http://127.0.0.1:9/v1", apiKey: "false", api: "openai-completions", models: [{ id: "local-1" }] };
	const providers = { anthropic: { apiKey: KEY }, "local-x": local };
	writeFileSync(join(roam.dataDir, "models.json"), JSON.stringify({ providers }));
	process.env.ANTHROPIC_API_KEY = KEY;
	const to = [];
	const { connect } = Socket.prototype;
	Socket.prototype.connect = function (...args) {
		const [{ host, port, path }] = [args[0]].flat();
		to.push(path ?? `${host}:${port}`);
		return connect.apply(this, args);
	};
	try {
		const link = await attach(roam);
		const terminal = await openTerminal(link);
		// A built-in provider, a compatible one and one of a plugin have different contracts.
		await until("the models", () => new Set(link.models().map((info) => info.from)).size === 3);
		for (const text of ["/model", "/model anthropic", "/model local-1", "/model faux-thinking"]) await enter(terminal, text);
		await until("the model", () => terminal.agent.state.model.id === "faux-thinking");
		await enter(terminal, "/thinking high");
		await until("the level", () => terminal.agent.state.thinkingLevel === "high");
		assert.equal(terminal.lists[0].options.length, link.models().length);
		assert.ok(terminal.lists[1].options.length > 3);
		assert.deepEqual([...new Set(to)], [new URL(roam.url).host]);
		assert.equal(terminal.blockedCalls(), 0);
		await terminal.close();
		link.close();
	} finally {
		Socket.prototype.connect = connect;
		delete process.env.ANTHROPIC_API_KEY;
		await roam.close();
	}
});
