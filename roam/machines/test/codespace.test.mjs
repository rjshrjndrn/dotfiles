// `codespace.sh`: only `up` starts the Codespace, and `tick` (from the plugin, each minute) stops it when no agent uses it.
// ../model/Codespace.tla has the rules. The files `used` and `alive` are the 2 times of the model.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const SCRIPT = new URL("../codespace.sh", import.meta.url).pathname;
// A `gh` with 1 Codespace, or none (state ""). It notes each call. A start or a creation makes it Available after 1 more question.
const GH = `#!/bin/bash
echo "$*" >> "$HOME/calls"
[ "$2" = ssh ] || [ "$(ps -o comm= -p $PPID)" = timeout ] || echo "no time limit: $*" >> "$HOME/bad"
[ ! -e /proc/$$/fd/9 ] || echo "holds the lock: $*" >> "$HOME/bad"
s=$(cat "$HOME/state")
case "$1 $2" in
"codespace list") [ -e "$HOME/broken" ] && { echo "no network" >&2; exit 1; }
	[ "$s" = Starting ] && echo Available > "$HOME/state"
	[ "$s" = ShuttingDown ] && echo Shutdown > "$HOME/state"
	[ -z "$s" ] || printf 'roam-x1\\t%s\\n' "$s" ;;
"codespace create"|"api -X") [ ! -e "$HOME/start-fails" ] || exit 1; echo Starting > "$HOME/state" ;;
"codespace stop") [ -e "$HOME/stop-fails" ] && exit 1; echo ShuttingDown > "$HOME/state" ;;
"codespace ssh") echo connected; [ ! -e "$HOME/stays" ] || exec sleep 60 ;;
esac
`;
const MINUTE = 60;
const HOUR = 60 * MINUTE;
const NEVER = undefined;

/** `used` and `alive`: how many seconds ago. */
function setup(t, state, { used = NEVER, alive = 0, files = [] } = {}) {
	const home = mkdtempSync(join(tmpdir(), "codespace-"));
	t.after(() => {
		const bad = existsSync(join(home, "bad")) && readFileSync(join(home, "bad"), "utf8");
		rmSync(home, { recursive: true });
		assert.equal(bad, false);
	});
	const dir = join(home, ".local/state/roam-codespace");
	mkdirSync(dir, { recursive: true });
	mkdirSync(join(home, "bin"));
	writeFileSync(join(home, "bin/gh"), GH, { mode: 0o755 });
	writeFileSync(join(home, "state"), state);
	writeFileSync(join(home, "calls"), "");
	for (const file of files) writeFileSync(join(home, file), "");
	const age = (file, seconds) => {
		if (seconds === NEVER) return;
		writeFileSync(join(dir, file), "");
		utimesSync(join(dir, file), Date.now() / 1000 - seconds, Date.now() / 1000 - seconds);
	};
	age("used", used);
	age("alive", alive);
	const env = { ...process.env, HOME: home, PATH: `${home}/bin:${process.env.PATH}`, ROAM_CODESPACE_PAUSE: "0.05" };
	const text = (file) => readFileSync(join(home, file), "utf8").trim();
	return {
		env,
		age,
		dir,
		run: (...args) => new Promise((resolve) => execFile("bash", [SCRIPT, ...args], { env, timeout: 10_000 }, (error, out, err) => resolve({ code: error?.code ?? 0, out, err }))),
		calls: () => text("calls"),
		state: () => text("state"),
		since: (file) => (existsSync(join(dir, file)) ? Date.now() / 1000 - statSync(join(dir, file)).mtimeMs / 1000 : NEVER),
	};
}
const STARTS = /codespace (create|ssh)|api -X/;

for (const state of ["", "Shutdown", "ShuttingDown", "Starting"]) {
	test(`proxy starts nothing when the state is "${state}"`, async (t) => {
		const x = setup(t, state, { used: 0 });
		const { code, err } = await x.run("proxy");
		assert.notEqual(code, 0);
		assert.match(err, /roam-codespace up/);
		assert.doesNotMatch(x.calls(), STARTS);
	});
}

test("proxy connects to a Codespace that runs", async (t) => {
	const x = setup(t, "Available", { used: 5 * MINUTE, alive: 170 });
	x.env.ROAM_CODESPACE_PAUSE = "5";
	const start = Date.now();
	assert.equal((await x.run("proxy")).out, "connected\n");
	assert.match(x.calls(), /codespace ssh -c roam-x1 --stdio/);
	assert.ok(Date.now() - start < 3000, "the end of SSH does not wait for the check of the plugin");
});

for (const [what, times] of [["nobody ran `up`", {}], ["the last tick is too old", { used: 0, alive: 190 }], ["the clock was set back", { used: 0, alive: -2 * HOUR }], ["the plugin never ran", { used: 0, alive: NEVER }]]) {
	test(`proxy makes no connection without a stop: ${what}`, async (t) => {
		const x = setup(t, "Available", { alive: 0, ...times });
		if (times.alive === NEVER && "alive" in times) rmSync(join(x.dir, "alive"));
		const { code, err } = await x.run("proxy");
		assert.notEqual(code, 0);
		assert.match(err, /roam-codespace up|plugin/);
		assert.doesNotMatch(x.calls(), STARTS);
	});
}

for (const [what, end] of [
	["the plugin stops", (x) => x.age("alive", 190)],
	["there is nothing to stop: this connection started the Codespace again", (x) => rmSync(join(x.dir, "used"))],
	["GitHub gives no answer, so nothing can stop the Codespace", async (x) => {
		x.age("used", 11 * MINUTE);
		x.age("alive", 170);
		writeFileSync(join(x.env.HOME, "broken"), "");
		assert.notEqual((await x.run("tick", "idle")).code, 0);
		assert.ok(x.since("alive") > 160, "a tick that fails is no sign of life");
		x.age("alive", 190);
	}],
]) {
	test(`proxy ends its connection when ${what}, and not before`, { timeout: 15_000 }, async (t) => {
		const x = setup(t, "Available", { used: 0, files: ["stays"] });
		const proxy = spawn("bash", [SCRIPT, "proxy"], { env: x.env, stdio: ["pipe", "pipe", "ignore"] });
		const closed = new Promise((resolve) => proxy.on("close", resolve));
		await new Promise((resolve) => proxy.stdout.once("data", resolve));
		assert.equal(await Promise.race([closed.then(() => "ended"), new Promise((r) => setTimeout(r, 500, "open"))]), "open");
		await end(x);
		await closed;
	});
}

test("up starts a stopped one, waits until it runs, and counts as use", async (t) => {
	const x = setup(t, "Shutdown");
	assert.equal((await x.run("up")).code, 0);
	assert.equal(x.state(), "Available");
	assert.match(x.calls(), /api -X POST \/user\/codespaces\/roam-x1\/start/);
	assert.doesNotMatch(x.calls(), /create/);
	assert.ok(x.since("used") < 5);
});

test("up waits for the end of a stop, then starts", async (t) => {
	const x = setup(t, "ShuttingDown");
	assert.equal((await x.run("up")).code, 0);
	assert.equal(x.state(), "Available");
});

test("up makes one when there is none, with the idle limit of GitHub", async (t) => {
	const x = setup(t, "");
	assert.equal((await x.run("up")).code, 0);
	assert.match(x.calls(), /codespace create .*-d roam --idle-timeout 10m/);
});

test("up starts nothing when it runs, but gives it more time", async (t) => {
	const x = setup(t, "Available", { used: 9 * MINUTE });
	assert.equal((await x.run("up")).code, 0);
	assert.doesNotMatch(x.calls(), STARTS);
	assert.ok(x.since("used") < 5);
});

test("up starts nothing when the plugin does not run", async (t) => {
	const x = setup(t, "Shutdown", { alive: 190 });
	const { code, err } = await x.run("up");
	assert.notEqual(code, 0);
	assert.match(err, /plugin/);
	assert.doesNotMatch(x.calls(), STARTS);
});

test("tick stops it 10 minutes after the last use, not before", async (t) => {
	const early = setup(t, "Available", { used: 9 * MINUTE });
	await early.run("tick", "idle");
	assert.equal(early.calls(), "");
	const late = setup(t, "Available", { used: 10 * MINUTE });
	await late.run("tick", "idle");
	assert.match(late.calls(), /codespace stop -c roam-x1/);
	assert.ok(late.since("used") > 9 * MINUTE, "it asks again until the Codespace is off");
	await late.run("tick", "idle"); // ShuttingDown
	await late.run("tick", "idle"); // Shutdown
	assert.equal(late.calls().match(/stop/g).length, 1);
	const calls = late.calls();
	await late.run("tick", "idle");
	assert.equal(late.calls(), calls, "no question to GitHub while there is nothing to stop");
});

test("tick with an agent there counts as use, but not for a Codespace that nobody started", async (t) => {
	const x = setup(t, "Available", { used: 11 * MINUTE });
	await x.run("tick", "busy");
	assert.ok(x.since("used") < 5);
	assert.equal(x.calls(), "");
	const none = setup(t, "Shutdown");
	await none.run("tick", "busy");
	assert.equal(none.since("used"), NEVER);
});

for (const answer of ["busy", "idle"]) {
	test(`tick ${answer} shows that the plugin runs`, async (t) => {
		const x = setup(t, "Shutdown", { alive: 5 * MINUTE });
		assert.equal((await x.run("tick", answer)).code, 0);
		assert.ok(x.since("alive") < 5);
	});
}

test("up that fails in its start leaves something to stop", async (t) => {
	const x = setup(t, "", { files: ["start-fails"] });
	assert.notEqual((await x.run("up")).code, 0);
	assert.ok(x.since("used") < 5);
});

test("up waits for a stop that runs", async (t) => {
	const x = setup(t, "Available", { used: 0 });
	const stop = spawn("flock", [join(x.dir, "lock"), "sleep", "1"], { stdio: "ignore" });
	await new Promise((resolve) => setTimeout(resolve, 300));
	const up = x.run("up");
	await new Promise((resolve) => setTimeout(resolve, 300));
	assert.equal(x.calls(), "");
	assert.equal((await up).code, 0);
	assert.equal(stop.exitCode, 0);
});

test("tick does not stop a Codespace that starts; the next tick does", async (t) => {
	const x = setup(t, "Starting", { used: 11 * MINUTE });
	await x.run("tick", "idle");
	assert.doesNotMatch(x.calls(), /stop/);
	await x.run("tick", "idle");
	assert.match(x.calls(), /stop/);
});

test("tick stops it when the clock was set back", async (t) => {
	const x = setup(t, "Available", { used: -2 * HOUR });
	await x.run("tick", "idle");
	assert.match(x.calls(), /stop/);
});

test("tick stops nothing while an `up` runs", async (t) => {
	const x = setup(t, "Available", { used: 11 * MINUTE });
	const up = spawn("flock", [join(x.dir, "lock"), "sleep", "2"], { stdio: "ignore" });
	t.after(() => up.kill());
	await new Promise((resolve) => setTimeout(resolve, 300));
	assert.equal((await x.run("tick", "idle")).code, 0);
	assert.equal(x.calls(), "");
});

test("a stop that fails comes again with the next tick", async (t) => {
	const x = setup(t, "Available", { used: 11 * MINUTE, files: ["stop-fails"] });
	assert.notEqual((await x.run("tick", "idle")).code, 0);
	rmSync(join(x.env.HOME, "stop-fails"));
	await x.run("tick", "idle");
	assert.equal(x.state(), "ShuttingDown");
});

test("down stops it at once", async (t) => {
	const x = setup(t, "Available", { used: 0 });
	assert.equal((await x.run("down")).code, 0);
	assert.match(x.calls(), /codespace stop -c roam-x1/);
	const off = setup(t, "Shutdown");
	assert.equal((await off.run("down")).code, 0);
	assert.doesNotMatch(off.calls(), /stop/);
});

for (const command of ["up", "down", "proxy", "state", "tick"]) {
	test(`${command} fails when GitHub does not answer, and makes no second Codespace`, async (t) => {
		const x = setup(t, "Available", { used: command === "tick" ? 11 * MINUTE : 0, files: ["broken"] });
		const { code, err } = await x.run(command, "idle");
		assert.notEqual(code, 0);
		assert.match(err, /no network/);
		assert.doesNotMatch(x.calls(), /create|stop|ssh|api/);
		if (command === "tick") assert.ok(x.since("used") > 10 * MINUTE);
	});
}

test("state tells the state; another word shows the usage", async (t) => {
	assert.equal((await setup(t, "Shutdown").run("state")).out, "Shutdown\n");
	assert.equal((await setup(t, "").run("state")).out, "none\n");
	const { code, err } = await setup(t, "Available").run();
	assert.notEqual(code, 0);
	assert.match(err, /up.*down.*state/);
});
