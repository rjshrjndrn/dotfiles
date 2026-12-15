// Reads ~/.pi/agent/skill-filter.json. Any problem means "filter nothing".
import { existsSync, readFileSync } from "node:fs";
import type { SkillFilterConfig } from "./filter.ts";

export function loadConfig(path: string): { config: SkillFilterConfig; warning?: string } {
  const empty: SkillFilterConfig = { projects: {} };
  if (!existsSync(path)) return { config: empty };

  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    return { config: empty, warning: `skill-filter: bad JSON in ${path}: ${(err as Error).message}` };
  }

  const projects = (raw as { projects?: unknown } | null)?.projects;
  if (!projects || typeof projects !== "object" || Array.isArray(projects)) {
    return { config: empty, warning: `skill-filter: "projects" must be an object in ${path}` };
  }

  const config: SkillFilterConfig = { projects: {} };
  const bad: string[] = [];
  for (const [key, entry] of Object.entries(projects as Record<string, unknown>)) {
    const hide = (entry as { hide?: unknown } | null)?.hide;
    if (Array.isArray(hide) && hide.every((h) => typeof h === "string")) config.projects[key] = { hide };
    else bad.push(key);
  }
  return bad.length
    ? { config, warning: `skill-filter: skipped entries with a bad "hide" list in ${path}: ${bad.join(", ")}` }
    : { config };
}
