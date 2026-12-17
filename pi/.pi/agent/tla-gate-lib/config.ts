// Reads <cwd>/<dirName>/tla-gate.json. A guard maps a TLA+ spec to the code it guards.
// Pi idiom: the extension passes CONFIG_DIR_NAME as dirName, and the config counts
// only in a trusted project (ctx.isProjectTrusted()).
import { existsSync, readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";

export type Guard = {
	name: string;
	spec: string; // absolute path of the root .tla module
	config: string; // absolute path of the .cfg file
	code: string[]; // globs, relative to cwd
};

export const CONFIG_FILE = "tla-gate.json";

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
