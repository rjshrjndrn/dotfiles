// The plugin reads which agents work on the Codespace, and tells it to `codespace.sh tick` each minute.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { makeThing, Things } from "@earendil-works/pi-roam/v1/server";
import { SshHost } from "@earendil-works/pi-roam/v1/ssh";
import { callAnswer } from "@earendil-works/pi-roam/v1/testing";
import { attach } from "../../tui/src/link.mjs";
import { startRoam } from "../../tui/test/fixture.ts";
import { machinesPlugin } from "../plugin.ts";
import { codespaceUse, worksOn } from "../server.ts";

const PLUGIN = fileURLToPath(new URL("../", import.meta.url));
const HOUR = 3_600_000;
const NOW = 100 * HOUR;
const row = (over: object) => ({ location: { machine: "m1", folder: "/w" }, run: { kind: "busy" }, lastActivityAt: NOW, ...over });

for (const [what, over, want] of [
	["an agent that runs there", {}, true],
	["a silent command of 2.9 hours", { lastActivityAt: NOW - 2.9 * HOUR }, true],
	["a run without a sign of life for 3 hours: a crash, or a command that hangs", { lastActivityAt: NOW - 3 * HOUR }, false],
	["an open session without a run", { run: { kind: "idle" } }, false],
	["a stopped run", { run: { kind: "stopped" } }, false],
	["an agent on another machine", { location: { machine: "m2", folder: "/w" } }, false],
	["a conversation without a location", { location: null }, false],
] as const) {
	test(`${want ? "use" : "no use"}: ${what}`, () => assert.equal(worksOn(row(over) as never, "m1" as never, NOW), want));
}

// biome-ignore-start lint/suspicious/noExplicitAny: a test that reads Roam's values as plain data
const until = async (what: string, check: () => unknown) => {
	for (const end = Date.now() + 20_000; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 100))) if (await check()) return;
	throw new Error(`timeout: ${what}`);
};
/** An SSH host in Roam. Nothing connects to it here. */
const addHost = (roam: any, host: string) =>
	roam.asServer(async (ctx: any) => {
		const input = { address: { host }, hostKeys: ["ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl"], signIn: { kind: "system" } };
		return (await makeThing(await ctx.get(Things, {}), SshHost, { workspace: roam.pi, name: host, input: input as never, by: { kind: "plugin", plugin: machinesPlugin.name } }, ctx)).thing;
	});

test("the use of each session counts, also in a project", async (t) => {
	const roam: any = await startRoam([callAnswer("bash", { command: "sleep 3" }), "DONE"]);
	t.after(() => roam.close());
	const project = await roam.make("Project", { kind: "pi.coding.project", input: { folder: roam.dataDir } });
	for (const session of [roam.session, await roam.make("Inside", { place: project })]) {
		const link: any = await attach({ url: roam.url, session, token: roam.token } as any);
		t.after(() => link.close());
		const { machine } = await link.folder();
		const use = (of = machine) => roam.asServer((ctx: any) => codespaceUse(ctx, of));
		assert.equal(await use(), false);
		await link.branch(link.main()).submit("go", "followUp", randomUUID());
		await until("the agent works", () => use());
		assert.equal(await use("another machine"), false);
		await until("the agent ends", async () => !(await use()));
	}
});

// Runs the command on this machine. ssh does not read $HOME, so the real one would connect to the user's Codespace.
const SSH = `#!/bin/bash
[[ " $* " != *" -G "* ]] || exec /usr/bin/ssh -F /dev/null "$@"
while (($#)) && [[ $1 != -- ]]; do shift; done
shift 2
exec bash -c "$*"
`;

/** Roam with the plugin, a home for its files, a `gh` that notes its calls and has no Codespace, and an `ssh` to this machine. */
async function installed(t: TestContext, replies?: unknown[]) {
	const home = mkdtempSync(join(tmpdir(), "roam-machines-"));
	mkdirSync(join(home, "bin"));
	writeFileSync(join(home, "bin/gh"), `#!/bin/bash\necho "$*" >> "${home}/calls"\n`, { mode: 0o755 });
	writeFileSync(join(home, "bin/ssh"), SSH, { mode: 0o755 });
	const { HOME, PATH } = process.env;
	Object.assign(process.env, { HOME: home, PATH: `${home}/bin:${PATH}` });
	const roam: any = await startRoam(replies as any, { plugins: [PLUGIN] });
	t.after(async () => {
		await roam.close();
		Object.assign(process.env, { HOME, PATH });
		rmSync(home, { recursive: true });
	});
	const file = (name: string) => join(home, ".local/state/roam-codespace", name);
	return {
		roam,
		home,
		used: file("used"),
		alive: () => existsSync(file("alive")),
		called: () => existsSync(join(home, "calls")),
	};
}

test("the plugin ticks at its start when Roam has the machine, and only then", async (t) => {
	const { roam, alive, called } = await installed(t);
	await addHost(roam, "elsewhere");
	await roam.restart();
	await new Promise((resolve) => setTimeout(resolve, 2000));
	assert.equal(alive(), false, "no Codespace in Roam: `up` must refuse");
	await addHost(roam, "codespace");
	await roam.restart();
	await until("a tick", alive);
	assert.equal(called(), false, "nothing was started, so there is no question to GitHub");
});
test("each minute, an agent on the Codespace counts as use, and nothing else does", { timeout: 180_000 }, async (t) => {
	const { roam, home, used, called } = await installed(t, [callAnswer("bash", { command: "sleep 70" }), "DONE"]);
	const old = () => {
		mkdirSync(dirname(used), { recursive: true });
		writeFileSync(used, "");
		utimesSync(used, Date.now() / 1000 - 660, Date.now() / 1000 - 660);
	};
	const machine = await addHost(roam, "codespace");
	old();
	const { url, token } = await roam.restart();
	await until("no agent is there: the plugin wants to stop it", called);
	await until("the tick ends", () => !existsSync(used));
	const session = await roam.make("There", { input: { model: roam.model, location: { kind: "folder", location: { machine, folder: home } } } });
	const link: any = await attach({ url, session, token } as any);
	t.after(() => link.close());
	rmSync(join(home, "calls"));
	old();
	await link.branch(link.main()).submit("go", "followUp", randomUUID());
	await until("the agent works there", () => roam.asServer((ctx: any) => codespaceUse(ctx, machine)));
	const fresh = () => existsSync(used) && Date.now() - statSync(used).mtimeMs < 60_000;
	for (const end = Date.now() + 65_000; !fresh() && Date.now() < end; ) await new Promise((resolve) => setTimeout(resolve, 500));
	assert.ok(fresh(), "the next tick notes the use");
	assert.equal(called(), false, "no stop during work");
});
// biome-ignore-end lint/suspicious/noExplicitAny: see above
