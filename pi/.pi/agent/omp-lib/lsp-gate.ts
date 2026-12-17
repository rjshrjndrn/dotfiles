/**
 * lsp gate: the 10 lsp_* tools cost about 3.7K prompt tokens. At session start,
 * keep them only when the project root (git root, else cwd) has a code project
 * marker. Post-edit diagnostics do not use these tools and stay on.
 */
import { existsSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const MARKERS = new Set(["package.json", "tsconfig.json", "go.mod", "pyproject.toml", "Cargo.toml"]);

export function hasProjectMarker(dir: string): boolean {
	try {
		return readdirSync(dir).some((f) => MARKERS.has(f) || f.endsWith(".tf"));
	} catch {
		return false;
	}
}

/** The nearest dir with a .git dir or file (worktree), else cwd. */
export function projectRoot(cwd: string): string {
	for (let d = cwd; ; d = dirname(d)) {
		if (existsSync(join(d, ".git"))) return d;
		if (dirname(d) === d) return cwd;
	}
}

export function lspGate(pi: ExtensionAPI) {
	pi.on("session_start", (_event, ctx) => {
		if (hasProjectMarker(projectRoot(ctx.cwd))) return;
		pi.setActiveTools(pi.getActiveTools().filter((n) => !n.startsWith("lsp_")));
	});
}
