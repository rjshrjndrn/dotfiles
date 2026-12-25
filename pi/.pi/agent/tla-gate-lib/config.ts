// Reads <dir>/<dirName>/tla-gate.json. A guard maps a TLA+ spec to the code it guards.
// Pi idiom: the extension passes CONFIG_DIR_NAME as dirName.
// findConfigDir finds <dir> from the edited file; ConfigCache reads each config one time.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

export type Guard = {
	name: string;
	spec: string; // absolute path of the root .tla module
	config: string; // absolute path of the .cfg file
	code: string[]; // globs, relative to the folder that holds the config folder
};

export const CONFIG_FILE = "tla-gate.json";

export type Lookup = { dir: string; guards: Guard[] } | { dir: string; error: string };

/** The real path of the file's folder, or of its nearest folder that exists. A folder path is its own folder. */
function existingFolder(file: string): string {
	let dir = existsSync(file) && statSync(file).isDirectory() ? resolve(file) : dirname(resolve(file));
	for (;;) {
		try {
			return realpathSync(dir);
		} catch {
			const up = dirname(dir);
			if (up === dir) return dir;
			dir = up;
		}
	}
}

/** The git root of a folder, or null (no repo, broken .git file, no git). No cache. */
function gitRoot(dir: string): string | null {
	try {
		const out = execFileSync("git", ["-C", dir, "rev-parse", "--show-toplevel"], { stdio: ["ignore", "pipe", "ignore"], encoding: "utf8" });
		return realpathSync(out.trim());
	} catch {
		return null;
	}
}

/** The folders to search for a config, nearest first. Without a git root: only the first one, or with `parents` each one above it. */
function searchPath(file: string, parents = false): string[] {
	const start = existingFolder(file);
	const root = gitRoot(start);
	const dirs = [start];
	for (let d = start; d !== root; ) {
		const up = dirname(d);
		if (up === d) return parents ? dirs : [start]; // no root, or it is not above the folder
		dirs.push((d = up));
	}
	return dirs;
}

const hasConfig = (dir: string, dirName: string, known?: (dir: string) => boolean) =>
	known?.(dir) || existsSync(join(dir, dirName, CONFIG_FILE));

/** Every folder from the file's folder up to the git root that holds a config, nearest first. */
export function findConfigDirs(file: string, dirName: string, known?: (dir: string) => boolean, parents = false): string[] {
	return searchPath(file, parents).filter((d) => hasConfig(d, dirName, known));
}

/** The nearest folder that holds <dirName>/tla-gate.json for a file, or null. */
export function findConfigDir(file: string, dirName: string, known?: (dir: string) => boolean, parents = false): string | null {
	return searchPath(file, parents).find((d) => hasConfig(d, dirName, known)) ?? null;
}

/**
 * Each config is read one time and kept by its folder, also when it is broken.
 * A change or delete in the session has no effect: otherwise one message could
 * remove a guard and then edit its code. /reload makes a new cache.
 * lookup gives the nearest config (for tlc_check {path}); lookupAll gives every
 * config up to the git root (for the gate), so a nested config cannot remove a guard.
 * `parents` (off in pi): when git gives no root, search each folder above too, so a fault of git frees no code.
 */
export class ConfigCache {
	private byDir = new Map<string, Lookup>();
	private dirName: string;
	#parents: boolean;
	constructor(dirName: string, { parents = false } = {}) {
		this.dirName = dirName;
		this.#parents = parents;
	}

	lookup(file: string): Lookup | null {
		const dir = findConfigDir(file, this.dirName, (d) => this.byDir.has(d), this.#parents);
		return dir ? this.load(dir) : null;
	}

	lookupAll(file: string): Lookup[] {
		return findConfigDirs(file, this.dirName, (d) => this.byDir.has(d), this.#parents).map((d) => this.load(d));
	}

	private load(dir: string): Lookup {
		let found = this.byDir.get(dir);
		if (!found) {
			try {
				found = { dir, guards: loadConfig(dir, { trusted: true, dirName: this.dirName }) ?? [] };
			} catch (e) {
				found = { dir, error: (e as Error).message };
			}
			this.byDir.set(dir, found);
		}
		return found;
	}
}

export function loadConfig(cwd: string, opts: { trusted: boolean; dirName: string }): Guard[] | null {
	if (!opts.trusted) return null;
	const file = join(cwd, opts.dirName, CONFIG_FILE);
	if (!existsSync(file)) return null;
	const fail = (key: string, why: string): never => {
		throw new Error(`${file}: ${key}: ${why}`);
	};

	let raw: unknown;
	try {
		raw = JSON.parse(readFileSync(file, "utf8"));
	} catch (e) {
		return fail("JSON", (e as Error).message);
	}
	const guardsRaw = (raw as { guards?: unknown })?.guards;
	if (!Array.isArray(guardsRaw) || guardsRaw.length === 0) fail("guards", "must be a non-empty array");

	const names = new Set<string>();
	return (guardsRaw as unknown[]).map((g, i) => {
		const at = `guards[${i}]`;
		const { name, spec, config, code } = (g ?? {}) as Record<string, unknown>;
		if (typeof spec !== "string" || !spec.endsWith(".tla")) fail(`${at}.spec`, "must be a path to a .tla file");
		if (typeof config !== "string" || !config.endsWith(".cfg")) fail(`${at}.config`, "must be a path to a .cfg file");
		if (!Array.isArray(code) || code.length === 0 || !code.every((c) => typeof c === "string" && c.length > 0)) {
			fail(`${at}.code`, "must be a non-empty array of globs");
		}
		if (name !== undefined && (typeof name !== "string" || name.length === 0)) fail(`${at}.name`, "must be a non-empty string");
		const guardName = (name as string | undefined) ?? basename(spec as string, ".tla");
		if (names.has(guardName)) fail(`${at}.name`, `"${guardName}" is used by two guards`);
		names.add(guardName);
		return { name: guardName, spec: resolve(cwd, spec as string), config: resolve(cwd, config as string), code: code as string[] };
	});
}
