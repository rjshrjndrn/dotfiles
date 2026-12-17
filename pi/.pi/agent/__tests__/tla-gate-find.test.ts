// tla-gate: find the config from the edited file, not from cwd.
//   - root: `git -C <folder> rev-parse --show-toplevel` on every lookup, from the
//     file's folder or its nearest folder that exists (no root cache: a worktree
//     made inside the main repo folder mid-session has its own root)
//   - exit 0: walk up from the folder to the root; the first .pi/tla-gate.json wins
//   - exit non-zero (no repo, broken .git file): check only the file's folder
//   - the parsed config is cached by its folder, one read per session
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ConfigCache, findConfigDir } from "../tla-gate-lib/config.ts";

const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", "-C", cwd, ...args], { stdio: "pipe" });

const tmp = () => realpathSync(mkdtempSync(join(tmpdir(), "tla-gate-find-")));

function config(dir: string, guards: unknown = [{ spec: "specs/Foo.tla", config: "specs/Foo.cfg", code: ["src/**"] }]) {
	mkdirSync(join(dir, ".pi"), { recursive: true });
	writeFileSync(join(dir, ".pi/tla-gate.json"), typeof guards === "string" ? guards : JSON.stringify({ guards }));
}

function gitRepo(): string {
	const dir = join(tmp(), "main");
	mkdirSync(join(dir, "src/foo"), { recursive: true });
	git(dir, "init", "-q");
	config(dir);
	return dir;
}

describe("findConfigDir", () => {
	it("walks up from the file's folder to the repo root", () => {
		const main = gitRepo();
		expect(findConfigDir(join(main, "src/foo/a.ts"), ".pi")).toBe(main);
	});

	it("uses the nearest folder that exists for a new file in a new folder", () => {
		const main = gitRepo();
		expect(findConfigDir(join(main, "src/new/deep/a.ts"), ".pi")).toBe(main);
	});

	it("takes the nearest of two configs", () => {
		const main = gitRepo();
		config(join(main, "src/foo"));
		expect(findConfigDir(join(main, "src/foo/a.ts"), ".pi")).toBe(join(main, "src/foo"));
		expect(findConfigDir(join(main, "src/b.ts"), ".pi")).toBe(main);
	});

	it("finds the repo config from a gitignored folder in the repo", () => {
		const main = gitRepo();
		writeFileSync(join(main, ".gitignore"), "tmp/\n");
		mkdirSync(join(main, "tmp/x"), { recursive: true });
		expect(findConfigDir(join(main, "tmp/x/a.ts"), ".pi")).toBe(main);
	});

	it("stops at the root of a worktree inside the main repo folder", () => {
		const main = gitRepo();
		git(main, "commit", "-q", "--allow-empty", "-m", "init");
		git(main, "worktree", "add", "-q", ".wt/w1");
		const wt = join(main, ".wt/w1");
		mkdirSync(join(wt, "src"), { recursive: true });
		expect(findConfigDir(join(wt, "src/a.ts"), ".pi")).toBeNull();
		config(wt);
		expect(findConfigDir(join(wt, "src/a.ts"), ".pi")).toBe(wt);
	});

	it("does not cache the root: a worktree made later has its own root", () => {
		const main = gitRepo();
		git(main, "commit", "-q", "--allow-empty", "-m", "init");
		expect(findConfigDir(join(main, ".wt/w1/src/a.ts"), ".pi")).toBe(main);
		git(main, "worktree", "add", "-q", ".wt/w1");
		expect(findConfigDir(join(main, ".wt/w1/src/a.ts"), ".pi")).toBeNull();
	});

	it("checks only the file's folder outside a git repo", () => {
		const plain = tmp();
		config(plain);
		mkdirSync(join(plain, "src"));
		expect(findConfigDir(join(plain, "a.ts"), ".pi")).toBe(plain);
		expect(findConfigDir(join(plain, "src/a.ts"), ".pi")).toBeNull();
	});

	it("checks only the file's folder under a broken .git file", () => {
		const main = gitRepo();
		const broken = join(main, "broken");
		mkdirSync(join(broken, "sub"), { recursive: true });
		writeFileSync(join(broken, ".git"), "gitdir: /nope\n");
		expect(findConfigDir(join(broken, "sub/a.ts"), ".pi")).toBeNull();
		config(join(broken, "sub"));
		expect(findConfigDir(join(broken, "sub/a.ts"), ".pi")).toBe(join(broken, "sub"));
	});

	it("follows a symlink to the real repo", () => {
		const main = gitRepo();
		const link = join(tmp(), "link");
		symlinkSync(join(main, "src"), link);
		expect(findConfigDir(join(link, "foo/a.ts"), ".pi")).toBe(main);
	});
});

describe("ConfigCache", () => {
	it("returns the folder and its guards, with paths relative to that folder", () => {
		const main = gitRepo();
		expect(new ConfigCache(".pi").lookup(join(main, "src/foo/a.ts"))).toEqual({
			dir: main,
			guards: [{ name: "Foo", spec: join(main, "specs/Foo.tla"), config: join(main, "specs/Foo.cfg"), code: ["src/**"] }],
		});
	});

	it("returns null when no config is found", () => {
		expect(new ConfigCache(".pi").lookup(join(tmp(), "a.ts"))).toBeNull();
	});

	it("reads a config one time: a later change or delete has no effect", () => {
		const main = gitRepo();
		const cache = new ConfigCache(".pi");
		const first = cache.lookup(join(main, "src/a.ts"));
		config(main, [{ spec: "specs/Bar.tla", config: "specs/Bar.cfg", code: ["lib/**"] }]);
		expect(cache.lookup(join(main, "src/a.ts"))).toEqual(first);
		rmSync(join(main, ".pi"), { recursive: true });
		expect(cache.lookup(join(main, "src/a.ts"))).toEqual(first);
	});

	it("returns the error of a broken config, and keeps it", () => {
		const main = gitRepo();
		config(main, "{oops");
		const cache = new ConfigCache(".pi");
		expect(cache.lookup(join(main, "src/a.ts"))).toEqual({ dir: main, error: expect.stringMatching(/tla-gate\.json: JSON/) });
		config(main);
		expect(cache.lookup(join(main, "src/a.ts"))).toMatchObject({ error: expect.any(String) });
	});
});

// Every config from the file's folder up to the git root applies, so a nested
// config cannot remove an outer guard.
describe("ConfigCache.lookupAll", () => {
	it("returns every config up to the git root, nearest first", () => {
		const main = gitRepo();
		const cache = new ConfigCache(".pi");
		expect(cache.lookupAll(join(main, "src/foo/a.ts")).map((l) => l.dir)).toEqual([main]);
		config(join(main, "src/foo"));
		expect(cache.lookupAll(join(main, "src/foo/a.ts")).map((l) => l.dir)).toEqual([join(main, "src/foo"), main]);
	});

	it("checks only the file's folder outside git", () => {
		const plain = tmp();
		config(plain);
		mkdirSync(join(plain, "src"));
		const cache = new ConfigCache(".pi");
		expect(cache.lookupAll(join(plain, "a.ts")).map((l) => l.dir)).toEqual([plain]);
		expect(cache.lookupAll(join(plain, "src/a.ts"))).toEqual([]);
	});

	it("keeps a broken config in the list", () => {
		const main = gitRepo();
		config(join(main, "src/foo"), "{oops");
		expect(new ConfigCache(".pi").lookupAll(join(main, "src/foo/a.ts"))).toEqual([
			{ dir: join(main, "src/foo"), error: expect.stringMatching(/JSON/) },
			expect.objectContaining({ dir: main }),
		]);
	});
});
