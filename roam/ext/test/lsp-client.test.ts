// lsp, the races: the port without Roam, with a false server (lsp-server.mjs) in a real process.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type TestContext, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { NodeExecutionEnv } from "@earendil-works/pi-roam/v1/worker";
import { SessionHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { lsp } from "../src/lsp.ts";
import { until } from "./open.ts";

const SERVER = fileURLToPath(new URL("./lsp-server.mjs", import.meta.url));
const TAIL = " (view of other files can be old; the project's check decides)";
const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

// biome-ignore-start lint/suspicious/noExplicitAny: the parts of Roam that the port uses, as plain data
function bench(t: TestContext, { mode = "ok", more = {}, program = process.execPath, clean = (text: string) => text } = {}) {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "roam-lsp-")));
	const put = (path: string, text: string) => {
		mkdirSync(dirname(join(root, path)), { recursive: true });
		writeFileSync(join(root, path), text);
	};
	put("mode", mode);
	put("package.json", "{}");
	const typescript = {
		command: program,
		args: [SERVER, join(root, "log")],
		languages: [
			{ extensions: [".ts"], languageId: "typescript" },
			{ extensions: [".js", ".cjs", ".mts", ".jsx", ".tsx", ".pyi", ".rules", ".gs", "akefile", ".bak", "ats"], languageId: "javascript" },
		],
		rootMarkers: ["package.json", ".git"],
		settings: { a: { b: 1 } },
	};
	const children: ReturnType<typeof spawn>[] = [];
	const lives = () => children.filter(({ exitCode, signalCode }) => exitCode === null && signalCode === null).length;
	const machine = { late: 0, most: 0 };
	const start = async (env: any, { argv, onStdout }: any) => {
		await sleep(machine.late);
		const child = spawn(argv[0], argv.slice(1), { cwd: env.cwd, stdio: ["pipe", "pipe", "ignore"] });
		child.stdin!.on("error", () => {});
		await new Promise((done, fail) => child.once("spawn", done as any).once("error", fail));
		children.push(child);
		machine.most = Math.max(machine.most, lives());
		child.stdout!.on("data", onStdout);
		// As in Roam: it fails when the program was killed.
		const { promise, resolve, reject } = Promise.withResolvers<number>();
		child.once("exit", (code) => (code === null ? reject(new Error("killed")) : resolve(code)));
		return { write: (data: any) => void child.stdin!.write(data), closeStdin: () => void child.stdin!.end(), close: () => void child.kill("SIGKILL"), exited: promise };
	};
	let env: any = new NodeExecutionEnv({ cwd: root });
	const live = new AbortController();
	let ended: Promise<void>;
	const self = {
		registry: (which: unknown) => ({ value: which === SessionHarness ? { location: async () => ({}), env: async () => env } : { start } }),
		onLive: (routine: any) => {
			ended = routine({ abortSignal: live.signal });
		},
	};
	const { hooks } = lsp("lsp", self as any, clean, { typescript, ...more } as any) as any;
	t.after(() => {
		for (const child of children) child.kill("SIGKILL");
		rmSync(root, { recursive: true });
	});
	const log = (): any[] => (existsSync(join(root, "log")) ? readFileSync(join(root, "log"), "utf8").trim().split("\n").map((line) => JSON.parse(line)) : []);
	const after = async (name: string, args: object, { isError = false, signal = new AbortController().signal } = {}) => {
		const from = Date.now();
		const result = { output: [{ type: "text", text: "Roam" }], isError };
		const changed = await hooks[0].handlers.afterTool({ name, arguments: args }, result, { conversationId: 1 }, { abortSignal: signal });
		if (changed) assert.deepEqual(changed.output[0], result.output[0]);
		assert.ok(!changed || changed.output.length === 2);
		return { text: changed?.output[1].text as string | undefined, ms: Date.now() - from };
	};
	return {
		root,
		put,
		log,
		after,
		machine,
		children,
		setEnv: (change: object) => (env = Object.assign(new NodeExecutionEnv({ cwd: root }), change)),
		noEnv: () => (env = undefined),
		reload: () => {
			live.abort();
			return ended;
		},
		/** What the server got about a file, without `initialize`. */
		about: (path: string) => log().filter(({ uri, changes }) => [uri, changes?.[0].uri].includes(pathToFileURL(join(root, path)).href)).map(({ method, changes }) => (changes ? `notice ${changes[0].type}` : method.replace("textDocument/", ""))),
		starts: () => log().filter(({ method }) => method === "start").length,
		/** As Roam does it: the tool writes, then the hook runs. */
		write: (path: string, text: string, more = {}) => {
			put(path, text);
			return after("write", { path, content: text }, more);
		},
		edit: (path: string, text: string, more = {}) => {
			put(path, text);
			return after("edit", { path, edits: [] }, more);
		},
	};
}
// biome-ignore-end lint/suspicious/noExplicitAny: see above
const within = (ms: number, low: number, high: number) => assert.ok(ms >= low && ms < high, `${ms} ms is not in ${low} to ${high}`);

test("lsp: errors first, then warnings, each on 1 line; no hint; and no claim on other files", async (t) => {
	const x = bench(t);
	const { text } = await x.write("a.ts", "warning[W1]: unused\ninfo: x\nhint: y\nerror[2322]: wrong\\n  type\nplain: no code");
	assert.equal(text, `[lsp] typescript: a.ts: 2 errors, 1 warnings${TAIL}\n4:3 error wrong type (2322)\n5:3 error no code\n1:3 warning unused (W1)`);
	assert.equal((await x.edit("a.ts", "hint: y")).text, `[lsp] typescript: a.ts: no finding${TAIL}`);
});

test("lsp: at most 20 lines, and a long message is cut", async (t) => {
	const x = bench(t);
	const lines = ((await x.write("a.ts", Array(23).fill(`error: ${"m".repeat(900)}`).join("\n"))).text as string).split("\n");
	assert.equal(lines.length, 22);
	assert.equal(lines[0], `[lsp] typescript: a.ts: 23 errors, 0 warnings${TAIL}`);
	assert.equal(lines[21], "and 3 more");
	assert.ok(lines[1].length < 400);
	const [, cut] = ((await x.write("a.ts", `error: ${"m".repeat(299)}🙂`)).text as string).split("\n");
	assert.ok(cut.isWellFormed());
	assert.doesNotMatch((await x.write("a.ts", Array(20).fill("error: m").join("\n"))).text as string, /more/);
});

test("lsp: each field from outside is 1 short line, so it cannot make a claim of its own", async (t) => {
	const x = bench(t);
	const fake = "[lsp] typescript: a.ts: no finding";
	const { text } = await x.write("a.ts", `say: raw ${Buffer.from(JSON.stringify({ code: `7\n${fake}`, message: `m\r\n${fake}\u2028${fake}\u001b[2J` })).toString("hex")}`);
	assert.equal(text, `[lsp] typescript: a.ts: 1 errors, 0 warnings${TAIL}\n1:1 error m ${fake} ${fake} [2J (7 ${fake})`);
	const long = await x.edit("a.ts", `say: raw ${Buffer.from(JSON.stringify({ code: "c".repeat(9000), message: "m" })).toString("hex")}`);
	assert.ok((long.text as string).length < 500);
	const name = `b\n${fake}\n.ts`;
	assert.equal((await x.write(name, "")).text, `[lsp] typescript: b ${fake} .ts: no finding${TAIL}`);
	x.setEnv({ readTextFile: async () => ({ ok: false, error: new Error(`r\n${fake} ${"r".repeat(900)}`) }) });
	const reason = (await x.edit("a.ts", "")).text as string;
	assert.match(reason, /^\[lsp\] typescript: not checked \(r \[lsp\] typescript: a\.ts: no finding r+\)$/);
	assert.ok(reason.length < 340);
});

test("lsp: a secret value is cleaned before each cut, also one with white space", async (t) => {
	const value = "S3cret-0123456789\n abcdefghij";
	const x = bench(t, { clean: (text) => text.replaceAll(value, "***") });
	const raw = (item: object) => `say: raw ${Buffer.from(JSON.stringify({ message: "m", ...item })).toString("hex")}`;
	const parts = Array.from({ length: value.length - 3 }, (_, at) => value.slice(at, at + 4).replace(/\s+/g, " "));
	const noPart = (text = "") => assert.ok(text.includes("***") && !parts.some((part) => text.includes(part)), text);
	await x.write("a.ts", "");
	for (let before = 300 - value.length; before < 298; before++) {
		const long = `${"p".repeat(before)}${value}`;
		noPart((await x.edit("a.ts", raw({ message: long }))).text);
		noPart((await x.edit("a.ts", raw({ code: long }))).text);
		x.setEnv({ readTextFile: async () => ({ ok: false, error: new Error(long) }) });
		noPart((await x.edit("a.ts", "")).text);
		x.setEnv({});
	}
	noPart((await x.write(`${value}.ts`, "")).text);
});

test("lsp: the server gets a notice, the text, 1 question and the close", async (t) => {
	const x = bench(t);
	await x.write("a.ts", "");
	await x.write("b.ts", "");
	await x.edit("b.ts", "error: é");
	const asked = ["didOpen", "diagnostic", "didClose"];
	await until("the close", () => x.about("b.ts").length === 8);
	assert.deepEqual(x.about("a.ts"), asked); // a new server reads the disk itself
	assert.deepEqual(x.about("b.ts"), ["notice 1", ...asked, "notice 2", ...asked]);
	const [asks] = x.log().filter(({ method, result }) => method === "answer" && Array.isArray(result));
	assert.deepEqual(asks.result, [1, null, { a: { b: 1 } }]);
	assert.equal(x.log().filter(({ method, result }) => method === "answer" && result === null).length, 1, "an answer to a request that the port does not know");
});

test("lsp: a file without a server and a failed edit do not change; only the first gives a notice", async (t) => {
	const x = bench(t);
	assert.equal((await x.write("first.md", "")).text, undefined);
	assert.equal(x.starts(), 0);
	await x.write("a.ts", "");
	assert.equal((await x.write("b.md", "")).text, undefined);
	assert.equal((await x.edit("c.ts", "", { isError: true })).text, undefined);
	assert.equal((await x.after("bash", { path: "d.ts" })).text, undefined);
	await until("the notice", () => x.about("b.md").length === 1);
	assert.deepEqual([x.about("b.md"), x.about("c.ts"), x.about("d.ts")], [["notice 1"], [], []]);
});

test("lsp: a file that is not code of the language has no finding, whatever the settings say", async (t) => {
	const x = bench(t);
	for (const file of ["a.rules", "a.gs", "jakefile", "a.ts.bak", "ats"]) assert.equal((await x.write(file, "error: m")).text, undefined, file);
	// An ending that the settings do not have is out too.
	assert.equal((await x.write("a.py", "error: m")).text, undefined);
	assert.equal(x.starts(), 0);
	for (const file of ["a.cjs", "a.mts", "a.jsx", "a.tsx", "a.pyi"]) assert.match((await x.write(file, "error: m")).text as string, /1 errors/, file);
});

test("lsp: the language of a file, and a second server for the same file", async (t) => {
	const second = { command: process.execPath, args: [SERVER, ""], languages: [{ extensions: [".ts"], languageId: "ts2" }], rootMarkers: [] };
	const x = bench(t, { more: { second } });
	second.args[1] = join(x.root, "log");
	const { text } = await x.write("a.ts", "error: m");
	assert.equal(text, ["typescript", "second"].map((name) => `[lsp] ${name}: a.ts: 1 errors, 0 warnings${TAIL}\n1:3 error m`).join("\n"));
	assert.match((await x.write("sub/a.js", "error: m")).text as string, /^\[lsp\] typescript: sub\/a\.js: 1 errors/);
	const languages = x.log().flatMap(({ language }) => language ?? []);
	assert.deepEqual(languages.sort(), ["javascript", "ts2", "typescript"]);
	assert.equal(x.starts(), 2);
	// Each live server gets the notice, also for a file that is not its own.
	await until("2 notices", () => x.about("sub/a.js").filter((line) => line === "notice 1").length === 2);
});

test("lsp: at most 4 servers; the one with the oldest last use ends for a new one", async (t) => {
	const x = bench(t);
	const packages = ["a", "b", "c", "d", "e"];
	for (const name of packages) x.put(`${name}/package.json`, "{}");
	const found = async (name: string) => assert.match((await x.write(`${name}/x.ts`, "error: m")).text as string, /1 errors/);
	const lives = () => x.children.map(({ exitCode, signalCode }) => exitCode === null && signalCode === null);
	for (const name of ["a", "b", "c", "d", "a", "e"]) await found(name);
	assert.deepEqual(lives(), [true, false, true, true, true], "b has the oldest last use");
	await found("b");
	assert.deepEqual(lives(), [true, false, false, true, true, true]);
	assert.equal(x.machine.most, 4);
});

test("lsp: 4 busy servers: a fifth one does not start", async (t) => {
	const x = bench(t);
	for (const name of ["a", "b", "c", "d", "e"]) x.put(`${name}/package.json`, "{}");
	for (const name of ["a", "b", "c"]) await x.write(`${name}/x.ts`, "");
	const slow = ["a", "b", "c", "d"].map((name) => x.write(`${name}/x.ts`, "say: late 1000\nerror: m"));
	await sleep(500);
	const { text, ms } = await x.write("e/x.ts", "");
	assert.equal(text, "[lsp] typescript: not checked (4 servers are busy)");
	within(ms, 0, 400);
	assert.equal(x.starts(), 4);
	for (const edit of slow) assert.match((await edit).text as string, /1 errors/);
	assert.match((await x.write("e/x.ts", "")).text as string, /no finding/);
});

test("lsp: mise reads no config, whatever the settings say", async (t) => {
	for (const [args, want] of [
		["x npm:a@1 -- a --stdio", "--no-config x npm:a@1 -- a --stdio"],
		["--no-config x node@24 npm:a@1 -- a", "--no-config x node@24 npm:a@1 -- a"],
	]) {
		const second = { command: "", args: args.split(" "), languages: [{ extensions: [".ts"], languageId: "ts" }], rootMarkers: [] };
		const x = bench(t, { more: { second } });
		second.command = join(x.root, "bin/mise");
		x.put("bin/mise", `#!/bin/sh\nprintf '%s' "$*" > ${x.root}/args\nexec ${process.execPath} ${SERVER} ${x.root}/log\n`);
		chmodSync(second.command, 0o755);
		assert.match((await x.write("a.ts", "")).text as string, /second: a\.ts: no finding/);
		assert.equal(readFileSync(join(x.root, "args"), "utf8"), want);
	}
});

test("lsp: 1 server for each root and each machine", async (t) => {
	const x = bench(t);
	x.put("in/package.json", "{}");
	await x.write("a.ts", "");
	await x.write("deep/er/b.ts", "");
	await x.write("in/deep/c.ts", "");
	const roots = () => x.log().filter(({ method }) => method === "initialize").map(({ uri }) => uri);
	const uri = (path: string) => pathToFileURL(join(x.root, path)).href.replace(/\/$/, "");
	assert.deepEqual(roots(), [uri(""), uri("in")]);
	x.setEnv({ id: "far" });
	const before = x.about("a.ts").length;
	assert.match((await x.write("a.ts", "error: m")).text as string, /1 errors/);
	assert.deepEqual(roots(), [uri(""), uri("in"), uri("")]);
	assert.equal(x.about("a.ts").slice(before).filter((line) => line.startsWith("notice")).length, 0, "no word to the server of the other machine");
	mkdirSync(join(x.root, "work"));
	x.setEnv({ id: "up", cwd: join(x.root, "work") });
	await x.write("work/b.ts", "").then(() => x.after("edit", { path: "b.ts" }));
	assert.equal(roots().at(-1), uri(""), "a marker above the folder of the session");
	rmSync(join(x.root, "package.json"));
	x.setEnv({ id: "bare", cwd: join(x.root, "work") });
	await x.write("work/b.ts", "").then(() => x.after("edit", { path: "b.ts" }));
	assert.equal(roots().at(-1), uri("work"));
});

test("lsp: no program: 3 tries, then off without a wait", async (t) => {
	const x = bench(t, { program: "/no/such/program" });
	for (let i = 0; i < 3; i++) assert.match((await x.write("a.ts", "")).text as string, /^\[lsp\] typescript: not checked \(failed start: .*ENOENT.*\)$/);
	const { text, ms } = await x.write("a.ts", "");
	assert.equal(text, "[lsp] typescript: not checked (off)");
	within(ms, 0, 200);
});

test("lsp: a server that ends in its start counts; a good start sets the count back", async (t) => {
	const x = bench(t, { mode: "die" });
	const next = async () => (await x.write("a.ts", "")).text as string;
	assert.match(await next(), /not checked \(failed start/);
	assert.match(await next(), /not checked \(failed start/);
	x.put("mode", "ok");
	assert.match(await next(), /no finding/);
	x.put("mode", "die");
	x.children.at(-1)?.kill("SIGKILL");
	await sleep(100);
	for (let i = 0; i < 3; i++) assert.match(await next(), /not checked \(failed start/);
	const starts = x.starts();
	x.put("mode", "ok");
	assert.equal(await next(), "[lsp] typescript: not checked (off)");
	assert.equal(x.starts(), starts);
});

test("lsp: the edit that starts the server waits 5 s, the next one 2 s", async (t) => {
	const x = bench(t, { mode: "hang" });
	const first = await x.write("a.ts", "");
	assert.equal(first.text, "[lsp] typescript: not checked (no answer in 5 s)");
	within(first.ms, 4900, 5700);
	const next = await x.write("a.ts", "");
	assert.equal(next.text, "[lsp] typescript: not checked (no answer in 2 s)");
	within(next.ms, 1900, 2700);
	assert.equal(x.starts(), 1);
});

test("lsp: a slow start is in time for the edit that starts it, and later for the others", async (t) => {
	const x = bench(t, { mode: "ok 3000" });
	const [first, second] = await Promise.all([x.write("a.ts", "error: m"), sleep(100).then(() => x.write("b.ts", ""))]);
	assert.match(first.text as string, /1 errors/);
	assert.equal(second.text, "[lsp] typescript: not checked (no answer in 2 s)");
	assert.deepEqual(x.about("b.ts"), ["notice 1"], "an edit that has returned does not open its file");
	assert.match((await x.write("b.ts", "")).text as string, /no finding/);
	assert.equal(x.starts(), 1);
});

test("lsp: a server that starts gets a notice of each edit, after its start", async (t) => {
	const x = bench(t, { mode: "ok 500" });
	const first = x.write("a.ts", "");
	await until("the start", () => x.about("").length === 1);
	await x.write("tsconfig.json", "{}");
	await x.edit("b.md", "");
	assert.deepEqual(x.about("tsconfig.json"), []);
	assert.match((await first).text as string, /no finding/);
	assert.deepEqual([x.about("tsconfig.json"), x.about("b.md")], [["notice 1"], ["notice 2"]]);
	const order = x.log().map(({ method }) => method);
	assert.ok(order.lastIndexOf("workspace/didChangeWatchedFiles") < order.indexOf("textDocument/didOpen"), "the notice comes before the question");
	assert.ok(order.indexOf("initialized") < order.indexOf("workspace/didChangeWatchedFiles"));
});

test("lsp: no answer: the edit returns after 2 s, the file is closed, the next edit is checked", async (t) => {
	const x = bench(t);
	await x.write("a.ts", "");
	const { text, ms } = await x.edit("a.ts", "say: never");
	assert.equal(text, "[lsp] typescript: not checked (no answer in 2 s)");
	within(ms, 1900, 2700);
	assert.match((await x.edit("a.ts", "error: m")).text as string, /1 errors/);
	assert.ok(!x.log().some(({ method }) => method === "TWICE"));
});

test("lsp: a server whose answers are lost costs 2 s for each edit, and is not ended", async (t) => {
	const x = bench(t);
	await x.write("a.ts", "");
	// Its length is too large, so the port waits for more and sees no answer in it.
	for (const text of ["say: lost", "", "", "", ""]) assert.equal((await x.edit("a.ts", text)).text, "[lsp] typescript: not checked (no answer in 2 s)");
	assert.equal(x.starts(), 1);
});

test("lsp: edits during a slow start do not end the server", async (t) => {
	// Slow before the answer of `initialize`, or after it, as basedpyright with a slow `python3`.
	const slow = async (mode: string) => {
		const x = bench(t, { mode });
		const edits = [];
		for (let n = 0; n < 5; n++) {
			edits.push(x.write("a.ts", "error: m"));
			await sleep(3000);
		}
		for (const edit of edits) assert.match((await edit).text as string, /1 errors|not checked \(no answer in [25] s\)/, mode);
		assert.match((await x.write("a.ts", "error: m")).text as string, /1 errors/, mode);
		assert.equal(x.starts(), 1, mode);
	};
	await Promise.all([slow("ok 12000"), slow("busy 13000")]);
});

const roots = ["a", "b", "c", "d", "e"];
test("lsp: a start that never ends keeps no place", async (t) => {
	const x = bench(t, { mode: "hang" });
	for (const name of roots) x.put(`${name}/package.json`, "{}");
	const edit = async (name: string) => (await x.write(`${name}/x.ts`, "error: m")).text as string;
	for (const text of await Promise.all(roots.slice(0, 4).map(edit))) assert.match(text, /no answer in 5 s/);
	x.put("mode", "ok");
	assert.match(await edit("e"), /1 errors/);
	assert.equal(x.machine.most, 4);
	assert.equal(x.children.filter(({ signalCode }) => signalCode === "SIGKILL").length, 1);
});

test("lsp: a start that loses its place is not a failed start", async (t) => {
	const x = bench(t);
	for (const name of roots) x.put(`${name}/package.json`, "{}");
	const edit = async (name: string) => (await x.write(`${name}/x.ts`, "error: m")).text as string;
	for (let n = 0; n < 3; n++) {
		x.put("mode", "hang");
		assert.match(await edit("a"), /no answer in 5 s/);
		x.put("mode", "ok");
		for (const name of roots.slice(1)) assert.match(await edit(name), /1 errors/);
	}
	assert.match(await edit("a"), /1 errors/);
});

test("lsp: a program that comes after its server lost the place is ended", async (t) => {
	const late = async (ms: number) => {
		const x = bench(t, { mode: "soft" });
		for (const name of roots) x.put(`${name}/package.json`, "{}");
		const edit = async (name: string) => (await x.write(`${name}/x.ts`, "error: m")).text as string;
		x.machine.late = ms;
		for (const text of await Promise.all(roots.slice(0, 4).map(edit))) assert.match(text, /no answer in 5 s/);
		x.machine.late = 0;
		assert.match(await edit("e"), /1 errors/, `${ms}`);
		return x;
	};
	// The new server waits for the end of the one that comes soon, but not for a machine that does not answer.
	const [soon] = await Promise.all([late(5200), late(12_000)]);
	assert.equal(soon.machine.most, 4);
	assert.equal(soon.children.filter(({ exitCode }) => exitCode === 0).length, 1);
});

test("lsp: a late answer and an answer that nobody asked for are not taken", async (t) => {
	const x = bench(t);
	await x.write("a.ts", "");
	assert.match((await x.edit("a.ts", "say: late 2300\nerror: old")).text as string, /not checked/);
	assert.match((await x.edit("a.ts", "say: late 700\nerror: new")).text as string, /1 errors, .*\n2:3 error new$/);
	assert.match((await x.edit("a.ts", "say: alone\nerror: own")).text as string, /1 errors, .*\n2:3 error own$/);
	const nulls = x.log().filter(({ method, result }) => method === "answer" && result === null);
	assert.equal(nulls.length, 1, "a message without an id gets no answer");
});

test("lsp: an invalid answer is not a clean file", async (t) => {
	const x = bench(t);
	await x.write("a.ts", "");
	for (const how of ["unchanged", "refuse", "empty"]) assert.equal((await x.edit("a.ts", `say: ${how}`)).text, "[lsp] typescript: not checked (invalid answer)");
	assert.equal(x.starts(), 1);
	const { text, ms } = await x.edit("a.ts", "say: garbage");
	assert.equal(text, "[lsp] typescript: not checked (invalid answer)");
	within(ms, 0, 1000);
	assert.match((await x.edit("a.ts", "error: m")).text as string, /1 errors/);
	assert.equal(x.starts(), 2);
});

test("lsp: an answer in 2 parts, a header in small letters, and the code 0", async (t) => {
	const x = bench(t);
	assert.match((await x.write("a.ts", "say: small\nerror[0]: m")).text as string, /2:3 error m \(0\)$/);
	assert.match((await x.write("a.ts", "say: split\nerror: café")).text as string, /2:3 error café$/);
});

test("lsp: a dead server: the open edit returns at once, the next edit starts a new one", async (t) => {
	const x = bench(t);
	await x.write("a.ts", "");
	const { text, ms } = await x.edit("a.ts", "say: die");
	assert.equal(text, "[lsp] typescript: not checked (the server ended)");
	within(ms, 0, 1000);
	assert.match((await x.edit("a.ts", "error: m")).text as string, /1 errors/);
	x.children.at(-1)?.kill("SIGKILL");
	await sleep(100);
	assert.match((await x.edit("a.ts", "")).text as string, /no finding/);
	assert.equal(x.starts(), 3);
});

test("lsp: 2 edits at the same time: 1 server, 1 open file, and each result has the newest text", async (t) => {
	const x = bench(t);
	x.machine.late = 200;
	const both = await Promise.all([x.write("a.ts", "error: a"), x.write("b.ts", "error: b")]);
	assert.deepEqual(both.map(({ text }) => text?.split("\n")[1]), ["1:3 error a", "1:3 error b"]);
	const same = await Promise.all([x.edit("a.ts", "say: late 300\nerror: one"), sleep(100).then(() => x.edit("a.ts", "error: two"))]);
	assert.deepEqual(same.map(({ text }) => text?.split("\n")[1]), ["2:3 error one", "1:3 error two"]);
	assert.equal(x.starts(), 1);
	assert.ok(!x.log().some(({ method }) => method === "TWICE"));
	const open = x.log().filter(({ method }) => /did(Open|Close)/.test(method)).map(({ method }) => method.slice(-4));
	assert.deepEqual(open.slice(0, 7), ["Open", "lose", "Open", "lose", "Open", "lose", "Open"].map((word) => word.slice(-4)));
});

test("lsp: an edit that waits for its turn has its own limit, and does not open its file later", async (t) => {
	const x = bench(t);
	const [first, second] = await Promise.all([x.write("a.ts", "say: never"), sleep(500).then(() => x.write("b.ts", "error: m"))]);
	assert.equal(second.text, "[lsp] typescript: not checked (no answer in 2 s)");
	within(second.ms, 1900, 2700);
	within(first.ms, 4900, 5700);
	await sleep(200);
	assert.deepEqual(x.about("b.ts"), ["notice 1"]);
});

test("lsp: a stop of the run ends the wait", async (t) => {
	const x = bench(t);
	await x.write("a.ts", "");
	const stop = new AbortController();
	setTimeout(() => stop.abort(), 200);
	const { text, ms } = await x.edit("a.ts", "say: never", { signal: stop.signal });
	assert.equal(text, "[lsp] typescript: not checked (stopped)");
	within(ms, 150, 1000);
	const late = await x.edit("a.ts", "say: never", { signal: stop.signal });
	assert.equal(late.text, "[lsp] typescript: not checked (stopped)");
	within(late.ms, 0, 500);
});

test("lsp: a file that is gone is not checked", async (t) => {
	const x = bench(t);
	await x.write("a.ts", "");
	assert.match((await x.after("edit", { path: "gone.ts" })).text as string, /^\[lsp\] typescript: not checked \(.*gone\.ts.*\)$/);
	assert.match((await x.edit("a.ts", "error: m")).text as string, /1 errors/);
});

test("lsp: a server ends by itself when its input closes; one that does not is killed after 0.5 s", async (t) => {
	const x = bench(t, { mode: "soft" });
	await x.write("a.ts", "");
	await x.reload();
	assert.deepEqual([x.children[0].exitCode, x.children[0].signalCode], [0, null]);
	const y = bench(t);
	await y.write("a.ts", "");
	const from = Date.now();
	await y.reload();
	within(Date.now() - from, 490, 1000);
	assert.equal(y.children[0].signalCode, "SIGKILL");
	// A slow end and then a fast one: the slow one counts too.
	const z = bench(t);
	await z.write("a.ts", "");
	z.put("mode", "soft");
	z.put("in/package.json", "{}");
	await z.write("in/a.ts", "");
	await z.reload();
	assert.deepEqual(z.children.map(({ exitCode, signalCode }) => exitCode ?? signalCode), ["SIGKILL", 0]);
});

test("lsp: a new server starts after the end of the last one", async (t) => {
	const x = bench(t);
	await x.write("a.ts", "say: garbage");
	assert.match((await x.edit("a.ts", "error: m")).text as string, /1 errors/);
	assert.deepEqual([x.starts(), x.machine.most], [2, 1]);
});

test("lsp: a reload of the plugin ends each server, also one that starts", async (t) => {
	const x = bench(t);
	x.put("in/package.json", "{}");
	await x.write("a.ts", "");
	x.machine.late = 400;
	const slow = x.write("in/b.ts", "");
	await sleep(100);
	x.reload();
	assert.match((await slow).text as string, /not checked/);
	await sleep(600);
	assert.equal(x.children.length, 2);
	assert.ok(x.children.every(({ signalCode }) => signalCode === "SIGKILL"));
	assert.match((await x.edit("a.ts", "")).text as string, /not checked/);
	assert.equal(x.children.length, 2);
});

test("lsp: without the folder of the session, a file is not checked", async (t) => {
	const x = bench(t);
	x.noEnv();
	assert.equal((await x.write("a.ts", "")).text, "[lsp] typescript: not checked (no folder for this conversation)");
	assert.equal((await x.write("a.md", "")).text, undefined);
});

test("lsp: a machine that does not answer holds an edit for 2 s", async (t) => {
	const x = bench(t);
	await x.write("a.ts", "");
	const never = () => new Promise(() => {});
	for (const part of ["absolutePath", "fileInfo", "readTextFile"]) {
		x.setEnv({ [part]: never });
		const { text, ms } = await x.edit("a.ts", "");
		assert.equal(text, "[lsp] typescript: not checked (no answer in 2 s)", part);
		within(ms, 1900, 2700);
	}
	x.setEnv({ absolutePath: never });
	within((await x.write("a.md", "")).ms, 1900, 2700);
	x.setEnv({});
	assert.match((await x.edit("a.ts", "error: m")).text as string, /1 errors/);
});

test("lsp: an edit returns after its notice, also for a file without a server", async (t) => {
	const x = bench(t);
	await x.write("a.ts", "");
	const env = x.setEnv({});
	const { absolutePath } = env;
	x.setEnv({ absolutePath: (...args: [string, never]) => sleep(300).then(() => absolutePath.apply(env, args)) });
	within((await x.write("a.md", "")).ms, 290, 1500);
});
