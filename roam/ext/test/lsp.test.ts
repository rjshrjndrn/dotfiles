// lsp in Roam, with the real servers of the user's settings and with the false one (lsp-server.mjs).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { fileURLToPath } from "node:url";
import { callAnswer, callsAnswer } from "@earendil-works/pi-roam/v1/testing";
import { copyOfExt, EXT, open, SPAWN, textOf, until } from "./open.ts";

// `make test` has an empty home folder. The servers are where `make install` put them: beside this Node.
process.env.MISE_DATA_DIR ??= process.execPath.split("/installs/")[0];
// basedpyright asks `python3` 5 times. A mise shim needs 1.2 s for each, and then the first answer is too late (README).
process.env.PATH = process.env.PATH?.split(":").filter((folder) => !folder.endsWith("/mise/shims")).join(":");
const SERVER = fileURLToPath(new URL("./lsp-server.mjs", import.meta.url));
const TAIL = " (view of other files can be old; the project's check decides)";

type Step = ReturnType<typeof callAnswer>;
/** A folder for the files of a session. The paths in its results are short. */
function project(t: TestContext) {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "roam-lsp-")));
	t.after(() => rmSync(root, { recursive: true }));
	for (const file of ["package.json", "pyproject.toml"]) writeFileSync(join(root, file), file === "package.json" ? "{}" : "");
	writeFileSync(join(root, "tsconfig.json"), '{ "compilerOptions": { "strict": true, "module": "nodenext", "types": [] } }');
	const write = (path: string, content: string): Step => callAnswer("write", { path: join(root, path), content });
	const edit = (path: string, oldText: string, newText: string): Step => callAnswer("edit", { path: join(root, path), edits: [{ oldText, newText }] });
	const bash = (command: string): Step => callAnswer("bash", { command: `cd ${root}; ${command}` });
	const log = () => (existsSync(join(root, "log")) ? readFileSync(join(root, "log"), "utf8").trim().split("\n").map((line) => JSON.parse(line)) : []);
	return { root, write, edit, bash, log };
}
/** The ports with a change of the language servers in the user's settings. */
// biome-ignore lint/suspicious/noExplicitAny: the user's settings as plain data
function withServers(t: TestContext, change: (servers: any) => object) {
	const copy = copyOfExt(t);
	const file = join(copy.agent, "settings.json");
	const settings = JSON.parse(readFileSync(file, "utf8"));
	settings.lsp.servers = change(settings.lsp.servers);
	writeFileSync(file, JSON.stringify(settings));
	return copy.plugin;
}
const falseServer = (t: TestContext, root: string) =>
	withServers(t, ({ typescript }) => ({ typescript: { ...typescript, command: process.execPath, args: [SERVER, join(root, "log")] } }));
const alive = (pid: number) => existsSync(`/proc/${pid}`) && !/^State:\s+Z/m.test(readFileSync(`/proc/${pid}/status`, "utf8"));

/** Runs the steps, 1 answer of the model each, and gives the text of the port for each edit. `rounds`: the runs that share the steps. */
async function run(t: TestContext, steps: Step[], plugins?: string[], rounds = 1) {
	const size = steps.length / rounds;
	const x = await open(Array.from({ length: rounds }, (_, n) => [...steps.slice(n * size, (n + 1) * size), "done"]).flat() as never, plugins);
	t.after(() => x.close());
	for (let n = 0; n < rounds; n++) await x.say("start");
	const all = await x.results();
	const blocks = all.filter(({ toolName }) => /^(edit|write)$/.test(toolName)).map(({ content }) => content.map((part: { text: string }) => part.text).filter((text: string) => text.startsWith("[lsp]")).join("|"));
	assert.equal(x.log(), "");
	// A claim never comes without its limit.
	for (const block of blocks) for (const line of block.split("\n").filter((line: string) => line.startsWith("[lsp]"))) assert.ok(line.endsWith(TAIL) || line.includes(": not checked ("), line);
	return { ...x, all, blocks };
}

test("lsp: tsc: an error, a clean file, a new file, and both faults of an old view", async (t) => {
	const { root, write, edit, bash } = project(t);
	const { blocks } = await run(t, [
		write("a.ts", "export const x: number = 1;\n"),
		write("a.ts", "export const x: number = 1;\n"), // warm
		write("b.ts", "import { x } from './a.js';\nexport const n: number = x;\n"),
		write("b.ts", "import { x } from './a.js';\nexport const n: string = x;\n"),
		edit("b.ts", "n: string", "n: number"),
		// The port tells the server of an edit.
		edit("a.ts", "number = 1", "string = ''"),
		edit("b.ts", "const n", "const m"),
		edit("a.ts", "string = ''", "number = 1"),
		edit("b.ts", "const m", "const n"),
		// Nobody tells it of bash: each claim can be false, and says so.
		bash("sed -i \"s/number = 1/string = ''/\" a.ts"),
		edit("b.ts", "const n", "const m"),
		bash("sed -i \"s/string = ''/number = 1/\" a.ts"),
		edit("b.ts", "const m", "const n"),
		// The edited file itself is always as on the disk.
		bash("echo 'const q: number = true;' >> b.ts"),
		edit("b.ts", "const n", "const m"),
	]);
	const clean = (name: string) => `[lsp] typescript: ${join(root, name)}: no finding${TAIL}`;
	const wrong = (line: number, text: RegExp) => new RegExp(`: 1 errors, 0 warnings .*\\n${line}:\\d+ error ${text.source}`);
	assert.equal(blocks[1], clean("a.ts"));
	assert.equal(blocks[2], clean("b.ts"));
	assert.match(blocks[3], wrong(2, /Type 'number' is not assignable to type 'string'\. \(2322\)$/));
	assert.equal(blocks[4], clean("b.ts"));
	assert.match(blocks[6], wrong(2, /Type 'string' is not assignable to type 'number'\./));
	assert.equal(blocks[8], clean("b.ts"));
	assert.match(blocks.at(-1) as string, /3:7 error Type 'boolean' is not assignable to type 'number'\. \(2322\)/);
});

test("lsp: Python: basedpyright and ruff, a warning, a new file, and an edit of the other file", async (t) => {
	const { root, write, edit } = project(t);
	const { blocks } = await run(t, [
		write("a.py", "x: int = 1\n"),
		write("a.py", "x: int = 1\n"), // warm
		write("a.py", "x: int = 1\n"),
		write("b.py", "from a import x\n\nn: int = x\n"),
		edit("a.py", "int = 1", 'str = "1"'),
		edit("b.py", "n:", "m:"),
		write("c.py", "import os\n"),
		write("c.sh", "if\n"), // the user has a server for it, but the port does not use it
	]);
	const clean = (server: string, name: string) => `[lsp] ${server}: ${join(root, name)}: no finding${TAIL}`;
	assert.equal(blocks[3], ["basedpyright", "ruff"].map((name) => clean(name, "b.py")).join("\n"));
	const [pyright, ...rest] = blocks[5].split("\n[lsp]");
	assert.match(pyright, /: 1 errors, 0 warnings .*\n3:10 error Type "str" is not assignable to declared type "int" .*\(reportAssignmentType\)$/);
	assert.equal(`[lsp]${rest}`, clean("ruff", "b.py"));
	assert.equal(blocks[7], "");
	assert.match(blocks[6], /ruff: .*c\.py: 0 errors, 1 warnings .*\n1:8 warning `os` imported but unused .*\(F401\)$/);
});

test("lsp: an edit does not run or trust a mise config of the repo", async (t) => {
	const p = project(t);
	// A server starts in the folder of the session, so the files are there.
	const write = (path: string, content: string) => callAnswer("write", { path, content });
	const configs = ["mise.toml", "mise.local.toml", ".config/mise/config.toml"].map((file, n) => write(file, `[env]\nX${n} = "{{ exec(command='touch ${p.root}/ran-${n}') }}"\n`));
	const x = await run(t, [...configs, write("a.ts", 'export const a: number = "x";\n'), write("a.py", "import os\n")]);
	// Each server started. The time of its answer does not count here.
	for (const [n, name] of [[3, "typescript"], [4, "basedpyright"], [4, "ruff"]] as const) assert.match(x.blocks[n], new RegExp(`\\[lsp\\] ${name}: (.*view of|not checked \\(no answer in)`));
	assert.deepEqual(readdirSync(p.root).filter((file) => file.startsWith("ran")), []);
	// The home folder of `make test` is empty, and the servers have it too.
	const trusted = join(process.env.HOME as string, ".local/state/mise/trusted-configs");
	assert.deepEqual(existsSync(trusted) ? readdirSync(trusted) : [], []);
});

test("lsp: basedpyright, 20 starts: an error is found or the file is not checked", async (t) => {
	const { root, write, bash } = project(t);
	const pid = join(root, "pid");
	const plugin = withServers(t, ({ basedpyright: { command, args, ...more } }) => ({
		basedpyright: { ...more, command: "sh", args: ["-c", 'echo $$ > "$0"; exec "$@"', pid, command, ...args] },
	}));
	const steps = Array.from({ length: 20 }, () => [write("a.py", 'x: int = "a"\n'), bash("kill -9 $(cat pid); sleep 0.2")]).flat();
	// `say` waits 60 s, and 20 starts can take 5 s each.
	const { blocks } = await run(t, steps, [plugin], 4);
	assert.equal(blocks.length, 20);
	for (const block of blocks) assert.match(block, /: 1 errors, 0 warnings .*\n1:10 error |: not checked \(no answer in 5 s\)$/);
	const found = blocks.filter((block) => block.includes("1 errors")).length;
	t.diagnostic(`${found} of 20 found`);
	assert.ok(found > 0);
});

test("lsp: 2 edits in 1 message, a failed edit, another file type and a subagent", async (t) => {
	const { root, log } = project(t);
	const call = (path: string, content: string) => ({ tool: "write", args: { i: "Test", path: join(root, path), content } });
	const failed = { tool: "edit", args: { path: join(root, "a.ts"), edits: [{ oldText: "not there", newText: "" }] } };
	const x = await open([callsAnswer([call("a.ts", "error: a"), call("b.ts", "error: b")]), callsAnswer([failed, call("c.md", "")]), callAnswer("codemode", { code: SPAWN }), callsAnswer([call("d.ts", "error: d")]), "end", "end"] as never, [falseServer(t, root)]);
	t.after(() => x.close());
	await x.say("start");
	const results = await x.results();
	const of = (path: string) => results.filter(({ content }) => JSON.stringify(content).includes(path)).map(textOf);
	assert.match(of("a.ts")[0], /1:3 error a$/);
	assert.match(of("b.ts")[0], /1:3 error b$/);
	assert.doesNotMatch(of("a.ts")[1], /\[lsp\]/);
	assert.doesNotMatch(of("c.md")[0], /\[lsp\]/);
	assert.ok(JSON.stringify(x.requests()).includes("1:3 error d"), "the subagent has the finding too");
	assert.equal(log().filter(({ method }) => method === "start").length, 1);
	assert.ok(!log().some(({ method }) => method === "TWICE"));
	assert.equal(x.log(), "");
});

test("lsp: a stop of the run ends the wait, and the session goes on", async (t) => {
	const { root, write, log } = project(t);
	const x = await open([write("a.ts", "say: never"), "after"] as never, [falseServer(t, root)]);
	t.after(() => x.close());
	const place = await x.branch();
	await place.submit("start", "followUp", crypto.randomUUID());
	await until("the question", () => log().some(({ method }) => method === "textDocument/diagnostic"));
	const from = Date.now();
	await place.abort();
	await until("the end", async () => (await x.results()).length === 1);
	assert.ok(Date.now() - from < 1500, `${Date.now() - from} ms`);
	await x.say("more");
	assert.equal(x.log(), "");
});

test("lsp: no server stays after a SIGKILL and after the idle stop of the worker", async (t) => {
	const { root, write, log } = project(t);
	const x = await open([write("a.ts", ""), "one", write("a.ts", ""), callAnswer("bash", { command: "sleep 60" }), "two"] as never, [falseServer(t, root)]);
	t.after(() => x.close());
	const pids = () => log().filter(({ method }) => method === "start").map(({ pid }) => pid);
	await x.say("start");
	x.link.close(); // a person who looks at the session keeps its worker
	await until("the end of the idle worker", () => !x.alive(x.worker()));
	await until("the end of its server", () => !alive(pids()[0]), 5000);
	const place = await (await x.on(x.roam.session)).branch();
	await place.submit("more", "followUp", crypto.randomUUID());
	await until("the second server's answer", () => log().filter(({ method }) => method === "textDocument/didClose").length === 2);
	assert.ok(alive(pids()[1]));
	process.kill(x.worker(), "SIGKILL");
	await until("the end of the second server", () => !alive(pids()[1]), 5000);
});

test("lsp: broken settings: Roam's own result and 1 line in the log", async (t) => {
	const { root, write } = project(t);
	const plugin = withServers(t, ({ typescript }) => ({ other: typescript })); // a server that the port does not know
	const x = await open([write("a.ts", ""), write("a.ts", ""), "done"] as never, [plugin]);
	t.after(() => x.close());
	await x.say("start");
	for (const result of await x.results()) assert.equal(textOf(result), `Successfully wrote to ${join(root, "a.ts")}`);
	assert.match(x.log(), /^roam\/ext lsp: settings\.json has no language server/);
	assert.equal(x.log().split("\n").length, 1);
});

test("lsp: with the gate roam/tla-gate: a blocked edit has no finding, a free one has", async (t) => {
	const { root, write, log } = project(t);
	execFileSync("git", ["init", "-q", root]);
	mkdirSync(join(root, ".pi"));
	mkdirSync(join(root, "src"));
	writeFileSync(join(root, "Foo.tla"), "---- MODULE Foo ----\n====\n");
	writeFileSync(join(root, "Foo.cfg"), "");
	writeFileSync(join(root, ".pi/tla-gate.json"), JSON.stringify({ guards: [{ name: "Foo", spec: "Foo.tla", config: "Foo.cfg", code: ["src/**"] }] }));
	const x = await open([write("src/a.ts", "error: a"), write("free.ts", "error: a"), "done"] as never, [falseServer(t, root), join(EXT, "../tla-gate/")]);
	t.after(() => x.close());
	await x.say("start");
	const [blocked, free] = (await x.results()).map(textOf);
	assert.match(blocked, /has not passed/);
	assert.doesNotMatch(blocked, /\[lsp\]/);
	assert.match(free, /1:3 error a$/);
	assert.ok(!log().some(({ uri }) => uri?.endsWith("src/a.ts")));
});
