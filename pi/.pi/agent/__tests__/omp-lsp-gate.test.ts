import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { hasProjectMarker, lspGate, projectRoot } from "../omp-lib/lsp-gate.ts";

/**
 * The 10 lsp_* tools cost about 3.7K prompt tokens. Spec: at session start,
 * pi keeps them only when the project root (git root, else cwd) has a code
 * project marker. Without one, it turns off all lsp_* tools and no others.
 */

const dirs: string[] = [];
function tmp(files: string[] = [], git = false): string {
	const d = mkdtempSync(join(tmpdir(), "lsp-gate-"));
	dirs.push(d);
	if (git) mkdirSync(join(d, ".git"));
	for (const f of files) writeFileSync(join(d, f), "");
	return d;
}
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

describe("hasProjectMarker", () => {
	it.each(["package.json", "tsconfig.json", "go.mod", "pyproject.toml", "Cargo.toml", "main.tf"])(
		"is true with %s", (f) => expect(hasProjectMarker(tmp([f]))).toBe(true));
	it("is false with no marker", () => expect(hasProjectMarker(tmp(["README.md", "Makefile"]))).toBe(false));
	it("is false for a missing dir", () => expect(hasProjectMarker("/no/such/dir")).toBe(false));
});

describe("projectRoot", () => {
	it("is the git root for a subdir", () => {
		const root = tmp([], true);
		const sub = join(root, "a", "b");
		mkdirSync(sub, { recursive: true });
		expect(projectRoot(sub)).toBe(root);
	});
	it("accepts a .git file (worktree)", () => {
		const root = tmp([".git"]);
		const sub = join(root, "x");
		mkdirSync(sub);
		expect(projectRoot(sub)).toBe(root);
	});
	it("is cwd when there is no git repo", () => {
		const d = tmp();
		expect(projectRoot(d)).toBe(d);
	});
});

describe("lspGate on session_start", () => {
	const ALL = ["read", "bash", "lsp_status", "lsp_hover", "mcp", "lsp_apply"];
	function run(cwd: string) {
		let active = [...ALL];
		const handlers: Record<string, Function> = {};
		const pi = {
			on: (e: string, h: Function) => (handlers[e] = h),
			getActiveTools: () => [...active],
			setActiveTools: (names: string[]) => (active = names),
		};
		lspGate(pi as any);
		handlers.session_start({ reason: "startup" }, { cwd });
		return active;
	}

	it("turns off only lsp_* tools when the root has no marker", () =>
		expect(run(tmp(["README.md"], true))).toEqual(["read", "bash", "mcp"]));
	it("keeps all tools when the git root has a marker", () => {
		const root = tmp(["go.mod"], true);
		const sub = join(root, "pkg");
		mkdirSync(sub);
		expect(run(sub)).toEqual(ALL);
	});
	it("checks the git root, not a marker in a subdir", () => {
		const root = tmp([], true);
		const sub = join(root, "web");
		mkdirSync(sub);
		writeFileSync(join(sub, "package.json"), "");
		expect(run(sub)).toEqual(["read", "bash", "mcp"]);
	});
});
