// The gate in a worker of Roam: when is an edit let through? The 2 conversations are the main one and a subagent's.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { conversationId } from "@earendil-works/pi-roam/v1/harness";
import { check, copy, edit, hold, repo, spec, start, write } from "./kit.ts";

const NOT_PASSED = /The spec of guard "Foo" .* has not passed since its last change\. Run tlc_check/;
const LOCK = (kind: string) => new RegExp(`Guard "Foo": another call changes its ${kind} now\\. Send the edit again in the next message\\.`);
const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

test("guarded code is blocked until the spec passes, and again after a change of the spec", async (t) => {
	const { root, put, read } = repo(t);
	const { say } = await start(t, root);
	const [first] = await say([edit("src/a.ts")]);
	assert.match(first!.text, NOT_PASSED);
	assert.equal(first!.error, true);
	assert.equal(read("src/a.ts"), "old");

	const [pass, changed] = await say([check()], [edit("src/a.ts")]);
	assert.match(pass!.text, /PASS Foo: 3 distinct states/);
	assert.equal(changed!.error, false);
	assert.equal(read("src/a.ts"), "new");

	const [, blocked] = await say([write("specs/Foo.tla", spec(1))], [edit("src/b.ts")]);
	assert.match(blocked!.text, NOT_PASSED);
	put("specs/Foo.tla", spec(2)); // the passed text again
	assert.equal((await say([edit("src/b.ts")]))[0]!.error, false);
	assert.equal(read("src/b.ts"), "new");
});

test("a file without a guard is free", async (t) => {
	const { root, read } = repo(t);
	const { say } = await start(t, root);
	await say([edit("free.ts"), write("src2/c.ts")]);
	assert.deepEqual([read("free.ts"), read("src2/c.ts")], ["new", "new"]);
});

test("a glob skips names that start with a dot, unless it writes the dot (README)", async (t) => {
	const { root, put, read } = repo(t, ["src/**", "pi/.pi/**", "src/.env"]);
	mkdirSync(join(root, "pi/.pi/agent"), { recursive: true });
	mkdirSync(join(root, "src/.x"));
	for (const file of ["src/.b.ts", "src/.x/a.ts", "pi/.pi/agent/a.ts", "src/.env"]) put(file, "old");
	const { say } = await start(t, root);
	const results = await say([edit("src/.b.ts"), edit("src/.x/a.ts"), edit("pi/.pi/agent/a.ts"), edit("src/.env")]);
	assert.deepEqual(results.map(({ error }) => error), [false, false, true, true]);
	assert.deepEqual([read("pi/.pi/agent/a.ts"), read("src/.env")], ["old", "old"]);
});

test("a broken config blocks each edit below its folder and names the fault", async (t) => {
	const { root, put, read } = repo(t);
	put(".pi/tla-gate.json", "{");
	const { say } = await start(t, root);
	const results = await say([edit("src/a.ts"), edit("free.ts"), check()]);
	for (const { text } of results) assert.match(text, /tla-gate config is broken: .*tla-gate\.json: JSON/);
	assert.deepEqual([read("src/a.ts"), read("free.ts")], ["old", "old"]);
});

test("a failure of git does not free the code", async (t) => {
	const path = process.env.PATH;
	t.after(() => void (process.env.PATH = path));
	for (const fault of ["a broken .git file", "the same, with the config in the cache", "no git repo", "no git in PATH"]) {
		const { root, read } = repo(t);
		const { say } = await start(t, root);
		if (fault === "no git repo") rmSync(join(root, ".git"), { recursive: true });
		if (fault === "no git in PATH") process.env.PATH = "/nope";
		if (fault === "the same, with the config in the cache") await say([edit("src/a.ts")]);
		const first = fault.includes("no git") ? check({ guard: "Nope" }) : write("src/.git", "gitdir: /nope");
		const results = await say([first], [edit("src/a.ts"), write("src/b.ts")]);
		process.env.PATH = path;
		for (const { text } of results.slice(1)) assert.match(text, NOT_PASSED, fault);
		assert.deepEqual([read("src/a.ts"), read("src/b.ts")], ["old", "old"], fault);
	}
});

test("a gate that cannot read the spec blocks", async (t) => {
	const { root, read } = repo(t);
	const { say } = await start(t, root);
	await say([check()]);
	rmSync(join(root, "specs"), { recursive: true });
	const [result] = await say([edit("src/a.ts")]);
	assert.match(result!.text, /blocked: .*ENOENT/);
	assert.equal(read("src/a.ts"), "old");
});

test("tlc_check tells the rule and the trace, and a variant unlocks nothing", async (t) => {
	const { root, put, read } = repo(t);
	put("specs/Bad.cfg", "SPECIFICATION Spec\nINVARIANT Small\nCHECK_DEADLOCK FALSE\n");
	const { say } = await start(t, root);
	const [variant, wrong, blocked] = await say([check({ config: "Bad.cfg" })], [check({ config: "../x.cfg" })], [edit("src/a.ts")]);
	assert.match(variant!.text, /PASS Foo \(Bad\.cfg\): .* A variant run does not unlock code edits\./);
	assert.match(wrong!.text, /name of a \.cfg file/);
	assert.match(blocked!.text, NOT_PASSED);

	put("specs/Foo.tla", spec(5));
	const [fail, still] = await say([check()], [edit("src/a.ts")]);
	assert.match(fail!.text, /FAIL Foo: invariant Small/);
	assert.match(fail!.text, /Counterexample \(4 states\):\nState 1: Init\n {2}x = 0\n.*x = 3/s);
	assert.match(still!.text, NOT_PASSED);
	assert.equal(read("src/a.ts"), "old");
});

test("tlc_check refuses an old PlusCal translation; translate writes it and counts as a change of the spec", async (t) => {
	const { root, put, read } = repo(t);
	put("specs/Foo.tla", "---- MODULE Foo ----\nEXTENDS Integers\n(* --algorithm Foo\nvariables x = 0;\nbegin\nA: x := 1;\nend algorithm; *)\nSmall == x < 3\n====\n");
	const { say } = await start(t, root);
	const [stale, both, code, next] = await say(
		[check()],
		[check({ translate: true }), edit("src/a.ts")],
		[edit("src/a.ts")],
	);
	assert.match(stale!.text, /FAIL Foo: Foo\.tla has PlusCal but no translation\. Run tlc_check with translate: true/);
	assert.match(both!.text, /PASS Foo/);
	assert.match(read("specs/Foo.tla"), /BEGIN TRANSLATION/);
	assert.equal(code!.error, true);
	assert.equal(next!.error, false);
	assert.equal(read("src/a.ts"), "new");
});

test("1 message never changes the spec and the code, also with a slow gate", async (t) => {
	const { root, read } = repo(t);
	const { say } = await start(t, root);
	const slow = async (path: string, ...calls: Parameters<typeof say>[0][number][]) => {
		const held = hold("z", [path]);
		void held.here.then(() => sleep(300)).then(held.free);
		return say([check()], calls);
	};
	await slow("specs/Foo.tla", write("specs/Foo.tla", spec(1)), edit("src/a.ts"));
	assert.deepEqual([read("specs/Foo.tla"), read("src/a.ts")], [spec(1), "old"]);
	await slow("src/a.ts", edit("src/a.ts"), write("specs/Foo.tla", spec(2)));
	assert.deepEqual([read("specs/Foo.tla"), read("src/a.ts")], [spec(1), "new"]);
	// Without a held call: the first call has ended, and the memory of the message still counts.
	const code = `await tools.write(${JSON.stringify(write("specs/Foo.tla", spec(2))[1])}); await tools.tlc_check({});
		return await tools.edit(${JSON.stringify(edit("src/b.ts")[1])}).catch(String);`;
	const [script] = await say([["codemode", { code }]]);
	assert.match(script!.text, /this message already changes its spec/);
	assert.deepEqual([read("specs/Foo.tla"), read("src/b.ts")], [spec(2), "old"]);
});

for (const [open, other] of [["code", "spec"], ["spec", "code"]] as const)
	test(`an open ${open} call of 1 conversation refuses a ${other} call of the other one`, async (t) => {
		const { root, read } = repo(t);
		const { say, begin, second } = await start(t, root);
		const calls = { code: edit("src/a.ts"), spec: write("specs/Foo.tla", spec(1)) };
		await say([check()]);
		const held = hold("z", [calls[open][1].path as string]);
		const first = await begin(undefined, [calls[open]]);
		await held.here;
		const [refused] = await (await begin(await second(), [calls[other]])).results;
		assert.match(refused!.text, LOCK(open));
		held.free();
		assert.equal((await first.results)[0]!.error, false);
		assert.deepEqual([read("src/a.ts"), read("specs/Foo.tla")], open === "code" ? ["new", spec(2)] : ["old", spec(1)]);
	});

test("a translation is a spec call for the lock", async (t) => {
	const { root } = repo(t);
	const { say, begin, second } = await start(t, root);
	await say([check()]);
	const held = hold("z", ["src/a.ts"]);
	const first = await begin(undefined, [edit("src/a.ts")]);
	await held.here;
	const [refused, plain] = await (await begin(await second(), [check({ translate: true }), check()])).results;
	assert.match(refused!.text, LOCK("code"));
	assert.match(plain!.text, /PASS Foo/); // it only reads
	held.free();
	await first.results;
});

test("a translation is gated as a write of its file, which can be code of another guard", async (t) => {
	const { root, put, read } = repo(t);
	const pluscal = "---- MODULE Bar ----\nEXTENDS Integers\n(* --algorithm Bar\nvariables x = 0;\nbegin\nA: x := 1;\nend algorithm; *)\nSmall == x < 3\n====\n";
	mkdirSync(join(root, "specs2"));
	put("specs2/Bar.tla", pluscal);
	put("specs2/Bar.cfg", read("specs/Foo.cfg"));
	const foo = { name: "Foo", spec: "specs/Foo.tla", config: "specs/Foo.cfg", code: ["src/**", "specs2/**"] };
	const bar = { name: "Bar", spec: "specs2/Bar.tla", config: "specs2/Bar.cfg", code: ["lib/**"] };
	put(".pi/tla-gate.json", JSON.stringify({ guards: [foo, bar] }));
	const { say } = await start(t, root);
	const translate = check({ guard: "Bar", translate: true });
	const [refused] = await say([translate]);
	assert.match(refused!.text, NOT_PASSED);
	assert.equal(read("specs2/Bar.tla"), pluscal);
	const [, passed] = await say([check({ guard: "Foo" })], [translate]);
	assert.match(passed!.text, /PASS Bar/);
	assert.match(read("specs2/Bar.tla"), /BEGIN TRANSLATION/);
});

test("a pass counts for the spec that the check read, not for a change during the check", async (t) => {
	const { root, put, read } = repo(t);
	const slow = (max: number) => spec(max).replace("x < 3\n", "x >= 0\n");
	put("specs/Foo.tla", slow(5_000_000));
	const { begin } = await start(t, root);
	const held = hold("z", [root]);
	const running = await begin(undefined, [check({ path: root })], [edit("src/a.ts")]);
	await held.here;
	held.free();
	await sleep(500); // the check runs for some seconds
	put("specs/Foo.tla", slow(1)); // an editor of a person
	const [pass, blocked] = await running.results;
	assert.match(pass!.text, /PASS Foo: 5000001 distinct/);
	assert.match(blocked!.text, NOT_PASSED);
	assert.equal(read("src/a.ts"), "old");
});

test("a spec call and a code call that come at the same time: only 1 passes", async (t) => {
	const { root } = repo(t);
	const { say, begin, second } = await start(t, root);
	await say([check()]);
	const held = hold("a", ["src/a.ts", "specs/Foo.tla"]);
	const runs = [
		await begin(undefined, [edit("src/a.ts")]),
		await begin(await second(), [write("specs/Foo.tla", spec(1))]),
	];
	await held.here;
	held.free();
	const results = (await Promise.all(runs.map((run) => run.results))).flat();
	assert.equal(results.filter(({ error }) => error).length, 1);
	assert.match(results.find(({ error }) => error)!.text, LOCK("(spec|code)"));
});

test("the end of 1 call does not end the lock of another call of that message", async (t) => {
	const { root, read } = repo(t);
	const { say, begin, second } = await start(t, root);
	await say([check()]);
	const held = hold("z", ["src/b.ts"]);
	const first = await begin(undefined, [edit("src/a.ts"), edit("src/b.ts")]);
	await held.here;
	while (read("src/a.ts") === "old") await sleep(20);
	await sleep(100);
	const [refused] = await (await begin(await second(), [write("specs/Foo.tla", spec(1))])).results;
	assert.match(refused!.text, LOCK("code"));
	held.free();
	await first.results;
});

test("while a message of the main conversation is open, a subagent changes the spec, checks it and changes the code", async (t) => {
	const { root, read } = repo(t);
	const { begin, second } = await start(t, root);
	const held = hold("z", ["free.ts"]);
	const first = await begin(undefined, [edit("free.ts")]);
	await held.here;
	await (await begin(await second(), [write("specs/Foo.tla", spec(1))], [check()], [edit("src/a.ts")])).results;
	assert.equal(read("src/a.ts"), "new");
	held.free();
	await first.results;
});

test("a person stops a run with an open code call: the lock does not stay", async (t) => {
	const { root, read } = repo(t);
	const { say, begin, second, durable } = await start(t, root);
	await say([check()]);
	const held = hold("z", ["src/a.ts"]);
	const first = await begin(undefined, [edit("src/a.ts")]);
	await held.here;
	const main = await (await durable()).conversation(conversationId("1" as never), context);
	const stop = main!.abort(context);
	held.free();
	await stop;
	await first.results.catch(() => {});
	assert.equal(read("src/a.ts"), "old");
	await (await begin(await second(), [write("specs/Foo.tla", spec(1))])).results;
	assert.equal(read("specs/Foo.tla"), spec(1));
});

test("a new worker has no pass, and an open code call of the old one does not write", async (t) => {
	const { root, read } = repo(t);
	const { say, begin, harness } = await start(t, root);
	await say([check()]);
	await harness.restart(context);
	assert.match((await say([edit("src/a.ts")]))[0]!.text, NOT_PASSED);
	assert.equal(read("src/a.ts"), "old");

	await say([check()]);
	const held = hold("z", ["src/a.ts"]);
	const { results } = await begin(undefined, [edit("src/a.ts")]);
	void results.catch(() => {}); // the old worker cannot tell the end
	await held.here;
	const restarted = harness.restart(context); // it waits for the held call
	await sleep(200);
	held.free();
	await restarted;
	assert.match((await say([edit("src/b.ts")]))[0]!.text, NOT_PASSED);
	assert.deepEqual([read("src/a.ts"), read("src/b.ts")], ["old", "old"]);
});

test("each way to write the path of a guarded file is blocked", async (t) => {
	const { root, put, read } = repo(t, ["src/**", "@odd/**", "my src/**", "it\u2019s/**"]);
	for (const dir of ["@odd", "my src", "it\u2019s"]) mkdirSync(join(root, dir));
	const files = ["src/a.ts", "@odd/b.ts", "src/c\u00a0d.ts", "my src/e.ts", "it\u2019s/f.ts"];
	for (const file of files) put(file, "old");
	symlinkSync(join(root, "src/a.ts"), join(root, "link.ts"));
	symlinkSync(join(root, "src"), join(root, "dir"));
	const { say } = await start(t, root);
	const paths = [
		...["src/a.ts", "src/../src/a.ts", join(root, "src/a.ts"), `file://${root}/src/a.ts`, "link.ts", "dir/a.ts"],
		...["@odd/b.ts", "src/c\u00a0d.ts", "src/c d.ts", "my src/e.ts", "my\u00a0src/e.ts", "it's/f.ts", "@src/a.ts"],
	];
	for (const path of paths) await say([edit(path)]);
	for (const file of files) assert.equal(read(file), "old", file);
	const missing = await say([edit("it's/f.ts"), edit("nope.ts")]);
	for (const [n, path] of ["it's/f.ts", "nope.ts"].entries())
		assert.ok(missing[n]!.text.includes(`No file at ${join(root, path)}. Write the path exactly as it is on disk.`), missing[n]!.text);
	for (const path of paths.filter((path) => !/my\u00a0|c d|it's|@src/.test(path))) await say([write(path)]); // the other 4 are new files
	for (const file of files) assert.equal(read(file), "old", file);
});

test("the agent does not change the config of the gate", async (t) => {
	const { root, put, read } = repo(t);
	const config = read(".pi/tla-gate.json");
	symlinkSync(join(root, ".pi/tla-gate.json"), join(root, "link.json"));
	put("target.json", config);
	mkdirSync(join(root, "sub/.pi"), { recursive: true });
	symlinkSync(join(root, "target.json"), join(root, "sub/.pi/tla-gate.json"));
	const { say } = await start(t, root);
	const own = { edits: [{ oldText: "Foo", newText: "Bar" }] };
	const results = await say(
		[["edit", { path: ".pi/tla-gate.json", ...own }], write(".pi/tla-gate.json", "{}"), write("link.json", "{}")],
		[write("sub/.pi/tla-gate.json", "{}"), write("src/.pi/tla-gate.json", "{}")],
	);
	for (const { text } of results) assert.match(text, /Only a person changes this file\. It is active after the worker starts again\./);
	assert.equal(read(".pi/tla-gate.json"), config);
	assert.equal(read("target.json"), config);
});

test("a folder that is not on the machine of Roam: no edit and no check", async (t) => {
	const { root, read } = repo(t);
	const { say, harness } = await start(t, root);
	const open = (await harness.harness(context)) as { env: (...args: unknown[]) => Promise<object> };
	const env = open.env.bind(open);
	open.env = async (...args) => Object.assign(await env(...args), { id: "ssh:other" });
	const results = await say([edit("src/a.ts"), write("free.ts"), check()]);
	for (const { text } of results) assert.match(text, /tla-gate cannot read this folder\./);
	assert.deepEqual([read("src/a.ts"), read("free.ts")], ["old", "old"]);
});

test("a path that Roam cannot resolve blocks and names the fault", async (t) => {
	const { root, read } = repo(t);
	const { say, harness } = await start(t, root);
	const open = (await harness.harness(context)) as { env: (...args: unknown[]) => Promise<object> };
	const env = open.env.bind(open);
	const absolutePath = async () => ({ ok: false, error: new Error("no such path") });
	open.env = async (...args) => Object.assign(await env(...args), { absolutePath });
	for (const { text } of await say([edit("src/a.ts"), write("src/b.ts")])) assert.match(text, /blocked: no such path/);
	assert.deepEqual([read("src/a.ts"), read("src/b.ts")], ["old", "old"]);
});

test("without the checker, tlc_check tells how to install it and guarded code stays blocked", async (t) => {
	const { root, read } = repo(t);
	const { say } = await start(t, root, { roam: copy(t, { checker: false }) });
	const results = await say([check(), edit("src/a.ts")], [edit("free.ts")]);
	for (const { text } of results.slice(0, 2)) assert.match(text, /tla-gate has no checker\. Run: npm ci --prefix .*\/tla-gate-lib/);
	assert.deepEqual([read("src/a.ts"), read("free.ts")], ["old", "new"]);
});

for (const gate of [true, false])
	test(`the line of the README for AGENTS.md: the model gets it ${gate ? "with" : "without"} the gate, and tlc_check is the sign`, async (t) => {
		const line = /^This repo has a TLA gate\..*$/m.exec(readFileSync(new URL("../README.md", import.meta.url), "utf8"));
		assert.ok(line, "the README has the line");
		const { root, put } = repo(t);
		put("AGENTS.md", `${line[0]}\n`);
		const { say, requests } = await start(t, root, { gate, prompt: true });
		await say([edit("free.ts")]);
		const request = JSON.stringify(requests[0]);
		assert.ok(request.includes(JSON.stringify(line[0]).slice(1, -1)));
		assert.equal(request.includes('"name":"tlc_check"'), gate);
	});

test("a library that does not load blocks each edit", async (t) => {
	const { root, read } = repo(t);
	const roam = copy(t);
	rmSync(join(roam, "../pi"), { recursive: true });
	const { say } = await start(t, root, { roam });
	const results = await say([edit("src/a.ts"), write("free.ts"), check()]);
	for (const { text } of results) assert.match(text, /Cannot find module .*tla-gate-lib/);
	assert.deepEqual([read("src/a.ts"), read("free.ts")], ["old", "old"]);
});

test("a check that a stop of the worker cuts does not run again", async (t) => {
	const { root, put } = repo(t);
	put("specs/Foo.tla", spec(3_000_000).replace("x < 3\n", "x >= 0\n"));
	const { begin, harness } = await start(t, root);
	const { results } = await begin(undefined, [check()]);
	void results.catch(() => {}); // the old worker cannot tell the end
	await sleep(1000);
	await harness.restart(context);
	for (let n = 0; n < 200 && harness.results().length === 0; n++) await sleep(50);
	assert.match(harness.results()[0]!.text, /interrupted/i);
});
