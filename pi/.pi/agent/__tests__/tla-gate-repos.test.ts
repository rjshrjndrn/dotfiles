// tla-gate in one session that edits many repos. The config comes from the edited
// file (findConfigDir), not from cwd.
//   - spec, cfg and globs are relative to the folder that holds .pi/
//   - passes and the batch rule use the key "<config folder>::<guard>"
//   - tlc_check {path} picks the config (default cwd); a block names the exact call
//   - a broken config blocks only edits under its own folder
//   - configs count in every repo; an untrusted session (--no-approve) has no gate
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("@earendil-works/pi-coding-agent", () => ({
	CONFIG_DIR_NAME: ".pi",
	isToolCallEventType: (name: string, e: { toolName: string }) => e.toolName === name,
}));
vi.mock("typebox", () => ({
	Type: { Object: (x: unknown) => x, Optional: (x: unknown) => x, String: () => ({}), Boolean: () => ({}) },
}));

import tlaGate from "../extensions/tla-gate.ts";

const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", "-C", cwd, ...args], { stdio: "pipe" });
const tmp = () => realpathSync(mkdtempSync(join(tmpdir(), "tla-gate-repos-")));
const SPEC = "---- MODULE Foo ----\nVARIABLE x\nInit == x = 0\nNext == x' = IF x = 0 THEN 1 ELSE 0\nInv == x \\in {0, 1}\n====\n";

/** A folder with specs/Foo.tla, specs/Foo.cfg and .pi/tla-gate.json. */
function project(dir: string, opts: { git?: boolean; code?: string[]; config?: string } = {}): string {
	for (const d of ["specs", "src/foo", ".pi"]) mkdirSync(join(dir, d), { recursive: true });
	writeFileSync(join(dir, "specs/Foo.tla"), SPEC);
	writeFileSync(join(dir, "specs/Foo.cfg"), "INIT Init\nNEXT Next\nINVARIANT Inv\n");
	const guards = [{ spec: "specs/Foo.tla", config: "specs/Foo.cfg", code: opts.code ?? ["src/foo/**"] }];
	writeFileSync(join(dir, ".pi/tla-gate.json"), opts.config ?? JSON.stringify({ guards }));
	if (opts.git ?? true) git(dir, "init", "-q");
	return dir;
}

function boot(cwd: string, trusted = true) {
	const handlers: Record<string, Function> = {};
	let tool: { execute: Function } | undefined;
	tlaGate({ on: (e: string, h: Function) => (handlers[e] = h), registerTool: (t: { execute: Function }) => (tool = t) } as never);
	const ctx = { cwd, isProjectTrusted: () => trusted, hasUI: false };
	handlers.session_start({}, ctx);
	return {
		turn: () => handlers.turn_start({}, ctx),
		write: (path: string) => handlers.tool_call({ type: "tool_call", toolName: "write", toolCallId: "t", input: { path, content: "x" } }, ctx),
		call: (toolName: string, input: Record<string, unknown>) => handlers.tool_call({ type: "tool_call", toolName, toolCallId: "t", input }, ctx),
		check: async (params: Record<string, unknown> = {}) => (await tool!.execute("id", params, undefined)).content[0].text as string,
	};
}

const call = (dir: string) => `tlc_check {"path":${JSON.stringify(dir)},"guard":"Foo"}`;

describe("tla-gate across repos", () => {
	it("gates a repo outside cwd, and the block names the exact tlc_check call", async () => {
		const repo = project(join(tmp(), "repo"));
		const pi = boot(tmp());
		const r = pi.write(join(repo, "src/foo/a.ts"));
		expect(r).toMatchObject({ block: true });
		expect(r.reason).toContain(call(repo));
		expect(await pi.check({ path: repo, guard: "Foo" })).toMatch(/^PASS Foo/);
		pi.turn();
		expect(pi.write(join(repo, "src/foo/a.ts"))).toBeUndefined();
	});

	it("takes any file under the config folder as path, and cwd by default", async () => {
		const repo = project(join(tmp(), "repo"));
		const pi = boot(join(repo, "src"));
		expect(await pi.check({ path: join(repo, "src/foo/a.ts") })).toMatch(/^PASS Foo/);
		expect(await pi.check()).toMatch(/^PASS Foo/);
		expect(await boot(tmp()).check()).toMatch(/No tla-gate config/);
	});

	it("keeps the same guard name in two repos apart", async () => {
		const a = project(join(tmp(), "a"));
		const b = project(join(tmp(), "b"));
		const pi = boot(tmp());
		expect(await pi.check({ path: a })).toMatch(/^PASS Foo/);
		pi.turn();
		expect(pi.write(join(a, "src/foo/x.ts"))).toBeUndefined();
		expect(pi.write(join(b, "src/foo/x.ts"))).toMatchObject({ block: true });
		// batch rule: a code edit in a and a spec edit in b in one message
		expect(pi.write(join(b, "specs/Foo.tla"))).toBeUndefined();
	});

	it("gives a worktree inside the main repo folder its own config and passes", async () => {
		const main = project(join(tmp(), "main"));
		writeFileSync(join(main, ".gitignore"), ".wt/\n");
		git(main, "add", "-A");
		git(main, "commit", "-q", "-m", "init");
		git(main, "worktree", "add", "-q", ".wt/w1");
		const wt = join(main, ".wt/w1");
		const pi = boot(main);
		expect(await pi.check()).toMatch(/^PASS Foo/);
		pi.turn();
		expect(pi.write(join(main, "src/foo/a.ts"))).toBeUndefined();
		const r = pi.write(join(wt, "src/foo/a.ts"));
		expect(r).toMatchObject({ block: true });
		expect(r.reason).toContain(call(wt));
		expect(await pi.check({ path: wt })).toMatch(/^PASS Foo/);
		pi.turn();
		expect(pi.write(join(wt, "src/foo/a.ts"))).toBeUndefined();
	});

	it("gates a gitignored folder inside a repo with the repo config", () => {
		const repo = project(join(tmp(), "repo"));
		writeFileSync(join(repo, ".gitignore"), "src/foo/scratch/\n");
		mkdirSync(join(repo, "src/foo/scratch"));
		expect(boot(tmp()).write(join(repo, "src/foo/scratch/a.ts"))).toMatchObject({ block: true });
	});

	it("checks only the file's folder outside git: no gate in a subfolder, no message", () => {
		const plain = project(join(tmp(), "plain"), { git: false, code: ["*.ts", "src/**"] });
		const pi = boot(plain);
		expect(pi.write(join(plain, "a.ts"))).toMatchObject({ block: true });
		expect(pi.write(join(plain, "src/foo/a.ts"))).toBeUndefined();
	});

	it("checks only the file's folder under a broken .git file", () => {
		const repo = project(join(tmp(), "repo"), { code: ["src/foo/**", "broken/**"] });
		mkdirSync(join(repo, "broken"));
		writeFileSync(join(repo, "broken/.git"), "gitdir: /nope\n");
		expect(boot(repo).write(join(repo, "broken/a.ts"))).toBeUndefined();
	});

	it("blocks only edits under a broken config's folder, except the config file", async () => {
		const bad = project(join(tmp(), "bad"), { config: "{oops" });
		const good = project(join(tmp(), "good"));
		const pi = boot(tmp());
		const r = pi.write(join(bad, "src/other.ts"));
		expect(r).toMatchObject({ block: true });
		expect(r.reason).toMatch(/bad\/\.pi\/tla-gate\.json.*JSON/s);
		expect(pi.write(join(bad, ".pi/tla-gate.json"))).toBeUndefined();
		expect(pi.write(join(tmp(), "free.ts"))).toBeUndefined();
		expect(await pi.check({ path: good })).toMatch(/^PASS Foo/);
		pi.turn();
		expect(pi.write(join(good, "src/foo/a.ts"))).toBeUndefined();
	});

	it("reads a config one time: one message cannot remove a guard and then edit its code", () => {
		const repo = project(join(tmp(), "repo"));
		const pi = boot(tmp());
		expect(pi.write(join(repo, "src/foo/a.ts"))).toMatchObject({ block: true });
		writeFileSync(join(repo, ".pi/tla-gate.json"), JSON.stringify({ guards: [{ spec: "specs/Foo.tla", config: "specs/Foo.cfg", code: ["lib/**"] }] }));
		pi.turn();
		expect(pi.write(join(repo, "src/foo/a.ts"))).toMatchObject({ block: true });
	});

	it("counts tlc_check {path, translate: true} as a spec edit of that guard", async () => {
		const repo = project(join(tmp(), "repo"));
		const pi = boot(tmp());
		expect(await pi.check({ path: repo })).toMatch(/^PASS Foo/);
		pi.turn();
		expect(pi.write(join(repo, "src/foo/a.ts"))).toBeUndefined();
		expect(pi.call("tlc_check", { path: repo, translate: true })).toMatchObject({ block: true });
	});

	it("has no gate in an untrusted session", async () => {
		const repo = project(join(tmp(), "repo"));
		const pi = boot(repo, false);
		expect(pi.write(join(repo, "src/foo/a.ts"))).toBeUndefined();
		expect(await pi.check()).toMatch(/off|untrusted|No tla-gate/i);
	});
});

// The bypass: a nested config with {"code":["nothing/**"]} was the nearest
// config, so it replaced the outer guard. Now every config up to the git root applies.
describe("nested configs", () => {
	const nested = (dir: string, code: string[], text?: string) => {
		mkdirSync(join(dir, ".pi"), { recursive: true });
		writeFileSync(join(dir, ".pi/tla-gate.json"), text ?? JSON.stringify({ guards: [{ spec: "../../specs/Foo.tla", config: "../../specs/Foo.cfg", code }] }));
	};

	it("a nested config added mid-session does not remove the outer guard", async () => {
		const repo = project(join(tmp(), "repo"));
		const pi = boot(tmp());
		expect(pi.write(join(repo, "src/foo/a.ts"))).toMatchObject({ block: true });
		nested(join(repo, "src/foo"), ["nothing/**"]);
		pi.turn();
		const r = pi.write(join(repo, "src/foo/a.ts"));
		expect(r).toMatchObject({ block: true });
		expect(r.reason).toContain(call(repo));
		expect(await pi.check({ path: repo })).toMatch(/^PASS Foo/);
		pi.turn();
		expect(pi.write(join(repo, "src/foo/a.ts"))).toBeUndefined();
	});

	it("a file that two configs guard needs a pass from each", async () => {
		const repo = project(join(tmp(), "repo"));
		const inner = join(repo, "src/foo");
		nested(inner, ["**"]);
		const pi = boot(tmp());
		expect(await pi.check({ path: repo })).toMatch(/^PASS Foo/);
		pi.turn();
		const r = pi.write(join(inner, "a.ts"));
		expect(r).toMatchObject({ block: true });
		expect(r.reason).toContain(call(inner));
		expect(await pi.check({ path: inner })).toMatch(/^PASS Foo/);
		pi.turn();
		expect(pi.write(join(inner, "a.ts"))).toBeUndefined();
	});

	it("a broken config blocks files under a valid nested config", () => {
		const repo = project(join(tmp(), "repo"), { config: "{oops" });
		nested(join(repo, "src/foo"), ["**"]);
		const r = boot(tmp()).write(join(repo, "src/foo/a.ts"));
		expect(r).toMatchObject({ block: true });
		expect(r.reason).toMatch(/config is broken.*JSON/s);
	});

	it("names the guard and the config folder apart in a block", () => {
		const repo = project(join(tmp(), "repo"));
		const r = boot(tmp()).write(join(repo, "src/foo/a.ts"));
		expect(r.reason).toContain(`guard "Foo" (config folder ${repo})`);
		expect(r.reason).not.toContain("::");
	});
});

// pi's write and edit tools call fs.writeFile on the path as given, and writeFile
// follows a file symlink (also a dangling one: it creates the target). So the gate
// must use the link target for the config lookup and for the globs.
describe("symlinked files", () => {
	it("blocks a write through a link outside the repo to a guarded file", () => {
		const t = tmp();
		const repo = project(join(t, "repo"));
		writeFileSync(join(repo, "src/foo/a.ts"), "x");
		mkdirSync(join(t, "out"));
		symlinkSync(join(repo, "src/foo/a.ts"), join(t, "out/a.ts"));
		const r = boot(t).write(join(t, "out/a.ts"));
		expect(r).toMatchObject({ block: true });
		expect(r.reason).toContain(`guard "Foo" (config folder ${repo})`);
	});

	it("blocks a write through a dangling link to a new guarded file", () => {
		const t = tmp();
		const repo = project(join(t, "repo"));
		mkdirSync(join(t, "out"));
		symlinkSync(join(repo, "src/foo/new.ts"), join(t, "out/new.ts"));
		expect(existsSync(join(repo, "src/foo/new.ts"))).toBe(false);
		expect(boot(t).write(join(t, "out/new.ts"))).toMatchObject({ block: true });
	});

	it("follows a chain of links with a relative hop and a dangling end", () => {
		const t = tmp();
		const repo = project(join(t, "repo"));
		mkdirSync(join(t, "out"));
		symlinkSync("../repo/src/foo/new.ts", join(t, "out/b.ts"));
		symlinkSync(join(t, "out/b.ts"), join(t, "out/a.ts"));
		expect(boot(t).write(join(t, "out/a.ts"))).toMatchObject({ block: true });
	});

	it("blocks a write through a link loop and names the loop", () => {
		const t = tmp();
		project(join(t, "repo"));
		mkdirSync(join(t, "out"));
		symlinkSync(join(t, "out/b.ts"), join(t, "out/a.ts"));
		symlinkSync(join(t, "out/a.ts"), join(t, "out/b.ts"));
		const r = boot(t).write(join(t, "out/a.ts"));
		expect(r).toMatchObject({ block: true });
		expect(r.reason).toMatch(/symlink/i);
	});

	it("allows a write through a link to an unguarded file", () => {
		const t = tmp();
		const repo = project(join(t, "repo"));
		mkdirSync(join(repo, "lib"));
		writeFileSync(join(repo, "lib/b.ts"), "x");
		mkdirSync(join(t, "out"));
		symlinkSync(join(repo, "lib/b.ts"), join(t, "out/b.ts"));
		expect(boot(t).write(join(t, "out/b.ts"))).toBeUndefined();
	});
});
