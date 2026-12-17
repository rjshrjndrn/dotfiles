// tla-gate decisions. Each test maps to the model (tla-gate-lib/model/TlaGate.tla).
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Guard } from "../tla-gate-lib/config.ts";
import { classify, MessageGate, PassStore } from "../tla-gate-lib/gate.ts";

const cwd = "/repo";
const foo: Guard = { name: "Foo", spec: "/repo/specs/Foo.tla", config: "/repo/specs/Foo.cfg", code: ["src/foo/**"] };
const bar: Guard = { name: "Bar", spec: "/repo/bar/Bar.tla", config: "/repo/bar/Bar.cfg", code: ["src/bar/*.ts"] };
const guards = [foo, bar];

const code = (name: string, passed: boolean) => [{ name, kind: "code" as const, passed }];
const spec = (name: string) => [{ name, kind: "spec" as const, passed: false }];

describe("classify", () => {
	it("finds code paths by glob, relative or absolute", () => {
		expect(classify("src/foo/a/b.ts", cwd, guards)).toEqual([{ guard: foo, kind: "code" }]);
		expect(classify("/repo/src/bar/x.ts", cwd, guards)).toEqual([{ guard: bar, kind: "code" }]);
	});

	it("finds every .tla and .cfg file in the spec folder, and the config file", () => {
		expect(classify("specs/Foo.tla", cwd, guards)).toEqual([{ guard: foo, kind: "spec" }]);
		expect(classify("specs/Helper.tla", cwd, guards)).toEqual([{ guard: foo, kind: "spec" }]);
		expect(classify("specs/Other.cfg", cwd, guards)).toEqual([{ guard: foo, kind: "spec" }]);
	});

	it("ignores paths that no guard covers", () => {
		expect(classify("src/bar/deep/x.ts", cwd, guards)).toEqual([]);
		expect(classify("specs/README.md", cwd, guards)).toEqual([]);
		expect(classify("/elsewhere/src/foo/a.ts", cwd, guards)).toEqual([]);
	});
});

// The same file can have many paths: through a symlink (~/.pi/agent links into
// ~/dotfiles), or in the forms that pi's edit and write tools accept (~, @, file://).
// The gate must see the file, not the path.
describe("classify: one file, many paths", () => {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "tla-gate-paths-")));
	const repo = join(root, "repo");
	mkdirSync(join(repo, "specs"), { recursive: true });
	mkdirSync(join(repo, "src/foo"), { recursive: true });
	writeFileSync(join(repo, "specs/Foo.tla"), "");
	writeFileSync(join(repo, "specs/Foo.cfg"), "");
	writeFileSync(join(repo, "src/foo/a.ts"), "");
	symlinkSync(join(repo, "src"), join(root, "srclink"));
	symlinkSync(repo, join(root, "repolink"));
	const g: Guard = { name: "Foo", spec: join(repo, "specs/Foo.tla"), config: join(repo, "specs/Foo.cfg"), code: ["src/foo/**"] };
	const home = process.env.HOME;
	afterEach(() => {
		process.env.HOME = home;
	});

	it("finds code through a symlinked folder", () => {
		expect(classify(join(root, "srclink/foo/a.ts"), repo, [g])).toEqual([{ guard: g, kind: "code" }]);
	});

	it("finds a new code file through a symlinked folder", () => {
		expect(classify(join(root, "srclink/foo/new/b.ts"), repo, [g])).toEqual([{ guard: g, kind: "code" }]);
	});

	it("finds a spec file through a symlinked folder", () => {
		expect(classify(join(root, "repolink/specs/Foo.tla"), repo, [g])).toEqual([{ guard: g, kind: "spec" }]);
	});

	it("works when pi runs in a symlinked folder", () => {
		expect(classify("src/foo/a.ts", join(root, "repolink"), [g])).toEqual([{ guard: g, kind: "code" }]);
		const linked: Guard = { ...g, spec: join(root, "repolink/specs/Foo.tla"), config: join(root, "repolink/specs/Foo.cfg") };
		expect(classify(join(repo, "specs/Foo.tla"), join(root, "repolink"), [linked])).toEqual([{ guard: linked, kind: "spec" }]);
	});

	it("reads ~, @ and file:// paths the way pi's tools do", () => {
		process.env.HOME = root;
		expect(classify("~/repo/src/foo/a.ts", repo, [g])).toEqual([{ guard: g, kind: "code" }]);
		expect(classify("@src/foo/a.ts", repo, [g])).toEqual([{ guard: g, kind: "code" }]);
		expect(classify(`file://${join(repo, "src/foo/a.ts")}`, repo, [g])).toEqual([{ guard: g, kind: "code" }]);
		// pi writes "foo\u00A0bar" to the folder "foo bar".
		const spaced: Guard = { ...g, code: ["src/foo bar/**"] };
		expect(classify("src/foo\u00A0bar/x.ts", repo, [spaced])).toEqual([{ guard: spaced, kind: "code" }]);
	});
});

describe("PassStore", () => {
	it("knows a pass only for the same guard and the same hash", () => {
		const passes = new PassStore();
		expect(passes.passed("Foo", "h1")).toBe(false);
		passes.record("Foo", "h1");
		expect(passes.passed("Foo", "h1")).toBe(true);
		expect(passes.passed("Foo", "h2")).toBe(false);
		expect(passes.passed("Bar", "h1")).toBe(false);
	});
});

describe("MessageGate", () => {
	// NoUncheckedCodeWrite
	it("blocks a code edit when the spec on disk has not passed", () => {
		const r = new MessageGate().decide(code("Foo", false));
		expect(r.allow).toBe(false);
		expect(r.allow === false && r.reason).toMatch(/tlc_check/);
	});

	// NoCodeWrite must fail: code edits still happen.
	it("allows a code edit when the spec on disk has passed", () => {
		expect(new MessageGate().decide(code("Foo", true)).allow).toBe(true);
	});

	it("allows spec edits and paths without a guard", () => {
		const gate = new MessageGate();
		expect(gate.decide(spec("Foo")).allow).toBe(true);
		expect(gate.decide([]).allow).toBe(true);
	});

	// Batch-aware: the race that the naive model shows.
	it("blocks a code edit after it allowed a spec edit in the same message", () => {
		const gate = new MessageGate();
		expect(gate.decide(spec("Foo")).allow).toBe(true);
		expect(gate.decide(code("Foo", true)).allow).toBe(false);
	});

	it("blocks a spec edit after it allowed a code edit in the same message", () => {
		const gate = new MessageGate();
		expect(gate.decide(code("Foo", true)).allow).toBe(true);
		expect(gate.decide(spec("Foo")).allow).toBe(false);
	});

	it("forgets the message after reset (a new turn)", () => {
		const gate = new MessageGate();
		gate.decide(code("Foo", true));
		gate.reset();
		expect(gate.decide(spec("Foo")).allow).toBe(true);
	});

	it("does not count a blocked call as allowed", () => {
		const gate = new MessageGate();
		expect(gate.decide(code("Foo", false)).allow).toBe(false);
		expect(gate.decide(spec("Foo")).allow).toBe(true);
	});

	it("keeps guards apart", () => {
		const gate = new MessageGate();
		expect(gate.decide(spec("Foo")).allow).toBe(true);
		expect(gate.decide(code("Bar", true)).allow).toBe(true);
	});

	it("records nothing when one of several matches blocks", () => {
		const gate = new MessageGate();
		expect(gate.decide([...spec("Bar"), ...code("Foo", false)]).allow).toBe(false);
		expect(gate.decide(code("Bar", true)).allow).toBe(true);
	});
});

describe("MessageGate block reasons", () => {
	const at = (kind: "spec" | "code", passed: boolean) => [
		{ name: "/r::Foo", guard: "Foo", dir: "/r", kind, passed, check: 'tlc_check {"path":"/r","guard":"Foo"}' },
	];

	it("names the guard and its config folder apart, not the key", () => {
		const r = new MessageGate().decide(at("code", false));
		expect(r.allow === false && r.reason).toMatch(/guard "Foo" \(config folder \/r\).*tlc_check \{"path":"\/r","guard":"Foo"\}/);
		expect(r.allow === false && r.reason).not.toContain("::");
	});

	it("does the same in the batch rule", () => {
		const gate = new MessageGate();
		expect(gate.decide(at("spec", false)).allow).toBe(true);
		const r = gate.decide(at("code", true));
		expect(r.allow === false && r.reason).toMatch(/guard "Foo" \(config folder \/r\)/i);
		expect(r.allow === false && r.reason).not.toContain("::");
	});
});
