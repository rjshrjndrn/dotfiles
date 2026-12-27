// acm in a session of a server that install.sh made: install.mjs <address> <folder of the agent> <with | without> (rg).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import * as v1 from "@earendil-works/pi-roam/v1";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { callAnswer } from "@earendil-works/pi-roam/v1/testing";
import { WebSocket } from "ws";
import { attach } from "../src/link.mjs";
import { until } from "./terminal.mjs";

const [url, folder, rg] = process.argv.slice(2);
const token = process.env.PI_ROAM_TOKEN;
const ctx = v1.BACKGROUND_CONTEXT;
const host = v1.createHost({});
await host.load([], ctx);
const socket = new WebSocket(url, v1.LINK_PROTOCOL, { headers: { authorization: `Bearer ${token}` } });
host.connect(v1.webSocketLink(socket), { principal: { kind: "server" } }, ctx);
const pi = await host.get(v1.Workspace, { workspace: v1.PI_WORKSPACE }, ctx);
const provider = async (name, script) => {
	const { thing } = await pi.makeThing({ kind: "roamtui.test-model.faux", name, input: { script } }, ctx);
	return { provider: thing, model: "faux-1", thinking: "off" };
};
const make = async (input) => (await pi.makeWorkspace({ kind: SessionWorkspace.name, name: "Demo", input }, ctx)).workspace;
const open = async (session) => {
	const link = await attach({ url, token, session });
	let view;
	await link.onView((now) => (view = now));
	const texts = async () => (await link.history()).flatMap(({ model }) => model ?? []).map(({ role, content }) => [role, typeof content === "string" ? content : content.map(({ text }) => text ?? "").join("")]);
	/** Sends `words`. The answer: the texts of the tool results of the run. */
	const say = async (words) => {
		const before = (await texts()).length;
		await link.submit(words, "followUp", randomUUID());
		const run = async () => (await texts()).slice(before);
		await until(`the end of the run: ${words}`, async () => (await run()).some(([role, text]) => role === "assistant" && text === "DONE") && !view?.docs["pi.live"]?.run, 60_000);
		return (await run()).filter(([role]) => role === "toolResult").map(([, text]) => text);
	};
	const kinds = async () => (await link.history()).map(({ kind }) => kind);
	return { link, say, kinds };
};

// The model picks an answer by the number of answers in the context.
const code = `return Object.keys(tools).filter((name) => name.startsWith("acm_")).sort().join(" ")`;
const first = await provider("First", [callAnswer("codemode", { code }), callAnswer("acm_recall", { query: "zebra" }), "DONE"]);
const empty = await open(await make({ model: first }));
const { machine } = await empty.link.folder();
empty.link.close();
const session = await open(await make({ model: first, location: { kind: "folder", location: { machine, folder } } }));
const [names, recalled] = await session.say("KEEP the blue door");
console.log(`in codemode: ${names}\nacm_recall: ${recalled}`);
assert.match(names, /acm_clear acm_collect_garbage acm_forget acm_save_memory$/);
if (rg === "with") assert.match(recalled, /The zebra is in the barn/);
else assert.match(recalled, /Old pi files: not readable \(spawn rg ENOENT\)/);

const question = (await session.link.history()).find(({ kind }) => kind === "pi.harness.input").id;
// After the slide the context has 1 answer or 0: a text, and not a second slide.
const calls = [callAnswer("acm_map", {}), callAnswer("acm_pin", { ids: [question], action: "pin" }), callAnswer("acm_slide", { keepMinutes: 0 })];
const second = await provider("Second", ["DONE", "DONE", "DONE", ...calls]);
await session.link.setModel(second);
const results = await session.say("prune");
console.log(results.join("\n--\n"));
assert.equal((await session.kinds()).filter((kind) => kind === "roamtui.ext.acm.slide").length, 1);

const { link } = session;
const copy = await open((await link.fork({ from: link.main(), at: await link.newest() }, first, { machine, folder })).id);
// Only acm's part of the copy writes this entry: tree/worker.ts found `forCopy`.
assert.equal((await copy.kinds()).filter((kind) => kind === "roamtui.ext.acm.kept").length, 1);
assert.match(JSON.stringify(await copy.link.history()), /KEEP the blue door/);
await copy.say("words in the copy");
copy.link.close();
link.close();
socket.close();
process.exit(0);
