// tla-gate: the option `parents` of ConfigCache, for Roam. A failure of git never makes the search smaller.
// pi does not set it: tla-gate-find.test.ts has the rules of pi.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { ConfigCache } from "../tla-gate-lib/config.ts";

const path = process.env.PATH;
afterEach(() => void (process.env.PATH = path));

/** Each fault leaves git without a root above `src/deep`. */
const faults: Record<string, (root: string) => void> = {
	"no git repo": (root) => rmSync(join(root, ".git"), { recursive: true }),
	"a broken .git file": (root) => writeFileSync(join(root, "src/.git"), "gitdir: /nope\n"),
	"no git in PATH": () => void (process.env.PATH = "/nope"),
	"a root that is not above the folder": (root) => {
		execFileSync("git", ["init", "-q", join(root, "src")]);
		execFileSync("git", ["-C", join(root, "src"), "config", "core.worktree", join(root, "specs")]);
	},
};

const guards = (name: string) => JSON.stringify({ guards: [{ name, spec: "specs/F.tla", config: "specs/F.cfg", code: ["src/**"] }] });
function repo() {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "tla-gate-parents-")));
	execFileSync("git", ["init", "-q", root]);
	for (const dir of [".pi", "specs", "src/deep/.pi"]) mkdirSync(join(root, dir), { recursive: true });
	writeFileSync(join(root, ".pi/tla-gate.json"), guards("Outer"));
	writeFileSync(join(root, "src/deep/.pi/tla-gate.json"), guards("Inner"));
	return root;
}
const names = (cache: ConfigCache, file: string) => cache.lookupAll(file).map((found) => ("guards" in found ? found.guards[0]!.name : found.error));

for (const [fault, make] of Object.entries(faults)) {
	it(`${fault}: finds each config above the file`, () => {
		const root = repo();
		make(root);
		const cache = new ConfigCache(".pi", { parents: true });
		expect(names(cache, join(root, "src/deep/a.ts"))).toEqual(["Inner", "Outer"]);
		expect(cache.lookup(join(root, "src/a.ts"))).toMatchObject({ dir: root });
	});

	it(`${fault}, after the configs are in the cache: the same configs`, () => {
		const root = repo();
		const cache = new ConfigCache(".pi", { parents: true });
		const before = cache.lookupAll(join(root, "src/deep/a.ts"));
		make(root);
		expect(cache.lookupAll(join(root, "src/deep/a.ts"))).toEqual(before);
	});

	it(`${fault}: without the option, only the folder of the file, as in pi`, () => {
		const root = repo();
		make(root);
		expect(names(new ConfigCache(".pi"), join(root, "src/deep/a.ts"))).toEqual(["Inner"]);
	});
}

it("with a git root, the search stops there", () => {
	const root = repo();
	execFileSync("git", ["init", "-q", join(root, "src/deep")]);
	expect(names(new ConfigCache(".pi", { parents: true }), join(root, "src/deep/a.ts"))).toEqual(["Inner"]);
});
