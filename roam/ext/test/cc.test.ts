// /cc in the terminal: a masked prompt gives a value to the worker, and no screen, notice or history has it.
import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { callAnswer } from "@earendil-works/pi-roam/v1/testing";
import { attach } from "../../tui/src/link.mjs";
import { openTerminal } from "../../tui/test/terminal.mjs";
import { EXT, open, textOf, until } from "./open.ts";
import { hostOf, PROVE, secretsOf, sha } from "./secrets.ts";

const V = "hunter2-FAKE-9f8e7d6c5b4a";
const CC = fileURLToPath(new URL("../terminal/cc.ts", import.meta.url));
const [ENTER, ESC] = ["\r", "\x1b"];

// biome-ignore-start lint/suspicious/noExplicitAny: a test client that reads Roam's values as plain data
type Options = { role?: "viewer" | "participant"; plugins?: string[]; link?: boolean };
/** A terminal with the extension. `link: false`: a terminal of Roam that does not give its link to extensions. */
async function start(t: TestContext, { role, plugins = [EXT], link = true }: Options = {}) {
	const x = await open([callAnswer("bash", { command: PROVE }), "end"], plugins);
	const token = role ? await x.roam.tokenOf(role) : x.roam.token;
	const own: any = await attach({ url: x.roam.url, session: x.roam.session, token } as any);
	const { host, socket } = await hostOf(x.roam, token);
	const hold = (contract: any) => host.hold(contract, { session: x.roam.session } as any, context);
	const roam = (api: any) => link && api.events.on("pi-roam:hold", (give: (it: typeof hold) => void) => give(hold));
	const terminal: any = await openTerminal(own, [roam] as never[], [CC] as never[]);
	t.after(async () => {
		socket.close();
		own.close();
		await terminal.close();
		await x.close();
	});
	const screens: string[] = [];
	const state = { prompts: 0 };
	/** Runs `/cc`; the person presses `keys` in the prompt. */
	const cc = async (args: string, keys: string[] = [], before = async () => {}) => {
		const { extensionRunner } = terminal.session;
		const from = terminal.notices.length;
		const custom = (make: any) =>
			new Promise((done) => {
				state.prompts++;
				const prompt = make({ requestRender() {} }, { fg: (_: string, text: string) => text }, { matches: () => false }, done);
				void before().then(() => {
					for (const key of keys) {
						prompt.handleInput(key);
						screens.push(prompt.render(80).join("\n"));
					}
				});
			});
		const ctx = extensionRunner.createCommandContext();
		await extensionRunner.getCommand("cc").handler(args, { ...ctx, hasUI: true, ui: { ...ctx.ui, custom, notify: (text: string) => terminal.notices.push(text) } });
		return terminal.notices.slice(from).join("\n") as string;
	};
	return { ...x, terminal, cc, screens, state, socket };
}
// biome-ignore-end lint/suspicious/noExplicitAny: see above

test("/cc NAME gives the value to a command; the screen has dots only", async (t) => {
	const x = await start(t);
	assert.equal(await x.cc(""), "No secrets.");
	assert.equal(await x.cc("k", [...V, ENTER]), "Secret $SEC_K is in memory.");
	assert.equal(x.screens.length, V.length + 1);
	for (let n = 4; n <= V.length; n++) assert.ok(!x.screens.join().includes(V.slice(0, n)));
	assert.match(x.screens.at(-1) ?? "", /•{25} \(25\)/);
	await x.say("go");
	assert.match(textOf((await x.results()).at(-1)), new RegExp(sha(V)));
	assert.equal(await x.cc(""), "Secrets: SEC_K");
	assert.equal(await x.cc("-d K"), "Secret K is removed.");
	assert.equal(await x.cc("-d K"), "No secret K.");
	assert.equal(await x.cc(""), "No secrets.");
	assert.ok(!JSON.stringify([x.terminal.notices, x.terminal.session.messages]).includes(V));
});

test("/cc: Esc, a value on the command line and a value that the worker refuses", async (t) => {
	const x = await start(t);
	assert.equal(await x.cc("K", ["a", ESC]), "Cancelled.");
	assert.match(await x.cc(`K ${V}`), /^Type only the name/);
	assert.equal(x.state.prompts, 1);
	const refused = await x.cc("K", [...`   ab-1$  `, ENTER]);
	assert.match(refused, /cannot be hidden/);
	assert.ok(!refused.includes("ab-1$"));
	assert.equal(await x.cc(""), "No secrets.");
});

test("/cc after a stop of the worker tells which value is lost", async (t) => {
	const x = await start(t);
	await x.cc("K", [...V, ENTER]);
	await x.say("go");
	const worker = x.worker();
	process.kill(worker);
	await until("the end of the worker", () => !x.alive(worker));
	assert.equal(await x.cc(""), "Secrets: SEC_K (lost: /cc K)");
});

test("/cc does not ask for a value that it cannot give", async (t) => {
	for (const options of [{ role: "viewer" }, { role: "participant" }, { plugins: [] }, { link: false }] as Options[]) {
		const x = await start(t, options);
		assert.match(await x.cc("K", [...V, ENTER]), options.role ? /no right/ : options.link === false ? /no way/ : /did not answer/);
		assert.equal(x.state.prompts, 0);
	}
});

test("/cc: a loss during the prompt; the value is not in the notice", async (t) => {
	const x = await start(t);
	const lose = async () => x.socket.close();
	const told = await x.cc("K", [...V, ENTER], lose);
	assert.match(told, /not sure/);
	assert.ok(!told.includes(V));
	const other = await secretsOf(x.roam);
	t.after(other.close);
	assert.deepEqual(await other.names(), []);
});
