// What `--pi-dir` takes from the user's own pi folder, and what it leaves there.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { takeFrom } from "../src/pi-dir.mjs";
import { BARE, openTerminal } from "./terminal.mjs";

/** His real keys. */
const KEYS = readFileSync(new URL("../../../pi/.pi/agent/keybindings.json", import.meta.url), "utf8");
const link = {
	...BARE,
	...{ main: () => "1", onMain() {}, branch: () => link, closed: new Promise(() => {}), isOpen: () => true },
	...{ onView: async (on) => on({ entries: [], docs: {} }), onReturned: async () => {} },
};

/** [his folder, the agent folder of the program, a file that code of his folder would write] */
function folders(t, files) {
	const root = mkdtempSync(join(tmpdir(), "pi-roam-dir-"));
	t.after(() => rmSync(root, { recursive: true }));
	const [his, agent] = ["his", "agent"].map((name) => join(root, name));
	for (const dir of [his, agent]) mkdirSync(dir);
	for (const [name, text] of Object.entries(files)) writeFileSync(join(his, name), text);
	return [his, agent, root];
}

test("--pi-dir: his keys and `hideThinkingBlock`, and nothing else of his settings", async (t) => {
	const [his, agent, root] = folders(t, { "keybindings.json": KEYS, "models.json": "{}", "auth.json": "{}", "SYSTEM.md": "his words" });
	const ran = join(root, "ran");
	const code = `import { writeFileSync } from "node:fs"; export default () => writeFileSync(${JSON.stringify(ran)}, "");`;
	for (const name of ["extensions", "package"]) {
		mkdirSync(join(his, name));
		writeFileSync(join(his, name, "index.mjs"), code);
	}
	writeFileSync(join(his, "package", "package.json"), JSON.stringify({ name: "p", version: "1.0.0", pi: { extensions: ["index.mjs"] } }));
	const settings = {
		...{ hideThinkingBlock: true, defaultProvider: "his", defaultModel: "his-model", theme: "light" },
		...{ extensions: [join(his, "extensions", "index.mjs")], packages: [join(his, "package")], skills: [his] },
		providers: { his: { apiKey: "sk-false-key", baseUrl: "http://127.0.0.1:9" } },
	};
	writeFileSync(join(his, "settings.json"), JSON.stringify(settings));
	const before = readdirSync(his, { recursive: true }).sort();
	const own = takeFrom(his, agent);
	assert.deepEqual(own, { hideThinkingBlock: true });
	assert.deepEqual(readdirSync(agent), ["keybindings.json"]);
	assert.equal(readFileSync(join(agent, "keybindings.json"), "utf8"), KEYS);

	const terminal = await openTerminal(link, [], [], own);
	const hides = () => terminal.session.settingsManager.getHideThinkingBlock();
	const all = () => JSON.stringify([terminal.session.settingsManager.getGlobalSettings(), terminal.session.modelRuntime.getAllModels().map((m) => m.provider)]);
	assert.equal(hides(), true);
	assert.doesNotMatch(all(), /his|sk-false|light/);
	await terminal.show(await terminal.read(link));
	assert.equal(hides(), true, "after a new attach");
	assert.deepEqual(readdirSync(root).sort(), ["agent", "his"], "no code of his folder ran");
	assert.deepEqual(readdirSync(his, { recursive: true }).sort(), before);
	await terminal.close();
});

test("--pi-dir: 1 of the 2 files is sufficient; other values of the setting do not count", (t) => {
	const ask = (files) => {
		const [his, agent] = folders(t, files);
		return [takeFrom(his, agent), readdirSync(agent)];
	};
	assert.deepEqual(ask({ "keybindings.json": "{}" }), [{}, ["keybindings.json"]]);
	assert.deepEqual(ask({ "settings.json": '\uFEFF{"hideThinkingBlock":true}' }), [{ hideThinkingBlock: true }, []]);
	for (const text of ["{}", "null", '{"hideThinkingBlock":"no"}']) assert.deepEqual(ask({ "settings.json": text }), [{ hideThinkingBlock: false }, []]);
});

test("--pi-dir: a wrong folder and a broken file are errors that name the path", (t) => {
	const [his, agent] = folders(t, { "models.json": "{}" });
	assert.throws(() => takeFrom(his, agent), { message: `No keybindings.json and no settings.json in ${his}` });
	assert.throws(() => takeFrom(join(his, "none"), agent), /No keybindings\.json and no settings\.json in .*none$/);
	writeFileSync(join(his, "settings.json"), "{");
	assert.throws(() => takeFrom(his, agent), (error) => error.message.startsWith(`${join(his, "settings.json")}: `));
});

for (const [what, name, spoil, code] of [
	["without the right to read", "keybindings.json", (path) => (writeFileSync(path, "{}"), chmodSync(path, 0)), "EACCES"],
	["with a dead link", "keybindings.json", (path) => symlinkSync("/none", path), "ENOENT"],
	["with a dead link", "settings.json", (path) => symlinkSync("/none", path), "ENOENT"],
])
	test(`--pi-dir ${what} as ${name}: an error with the path and the cause`, { skip: process.getuid() === 0 }, (t) => {
		const good = name === "settings.json" ? "keybindings.json" : "settings.json";
		const [his, agent] = folders(t, { [good]: "{}" });
		spoil(join(his, name));
		assert.throws(() => takeFrom(his, agent), (error) => error.message.startsWith(`${join(his, name)}: ${code}`));
	});
test("--pi-dir: a folder without the right to read is an error with the cause", { skip: process.getuid() === 0 }, (t) => {
	const [his, agent] = folders(t, { "keybindings.json": "{}" });
	chmodSync(his, 0);
	try {
		assert.throws(() => takeFrom(his, agent), (error) => error.message.startsWith(`${join(his, "keybindings.json")}: EACCES`));
	} finally {
		chmodSync(his, 0o700);
	}
});

for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129]])
	test(`${signal} while Roam is silent at the start: exit ${code}, and the copy of his keys is gone`, async (t) => {
		const [his, , root] = folders(t, { "keybindings.json": KEYS });
		const silent = createServer(() => {}).listen(0, "127.0.0.1");
		t.after(() => silent.close());
		await once(silent, "listening");
		const temp = join(root, "temp");
		mkdirSync(temp);
		const bin = fileURLToPath(new URL("../bin/pi-roam-tui.mjs", import.meta.url));
		const args = [bin, "--url", `ws://127.0.0.1:${silent.address().port}/chord`, "--session", "x", "--pi-dir", his];
		const connected = once(silent, "connection");
		const child = spawn(process.execPath, args, { env: { ...process.env, TMPDIR: temp, PI_ROAM_TOKEN: "x" }, stdio: "ignore" });
		const ended = once(child, "exit");
		const [socket] = await connected;
		t.after(() => socket.destroy());
		const copy = () => readdirSync(temp, { recursive: true }).some((name) => name.endsWith("keybindings.json"));
		assert.ok(copy());
		child.kill(signal);
		assert.deepEqual(await ended, [code, null]);
		assert.deepEqual(readdirSync(temp).filter((name) => name.startsWith("pi-roam-tui-")), []);
	});
