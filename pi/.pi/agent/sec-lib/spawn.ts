// /sec spawn context (Sec.tla Spawn). The bash call gets only the secrets
// that its command names, as shell variables that children do not get.

import { envName, referencedNames } from "./names.ts";
import type { Entry } from "./redact.ts";

export type SpawnContext = { command: string; cwd: string; env: NodeJS.ProcessEnv };

export function secSpawn(ctx: SpawnContext, entries: Entry[]): SpawnContext {
	const used = new Set(referencedNames(ctx.command, entries.map((e) => e.name)));
	const stale = entries.some((e) => !used.has(e.name) && envName(e.name) in ctx.env);
	if (used.size === 0 && !stale) return ctx;
	const env = { ...ctx.env };
	for (const e of entries) {
		if (used.has(e.name)) env[envName(e.name)] = e.value;
		else delete env[envName(e.name)];
	}
	if (used.size === 0) return { ...ctx, env };
	const names = [...used].map(envName).join(" ");
	return { ...ctx, env, command: `export -n ${names}\n${ctx.command}` };
}
