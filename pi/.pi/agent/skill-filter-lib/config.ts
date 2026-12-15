// Reads ~/.pi/agent/skill-filter.json. Any problem means "filter nothing".
import { existsSync, readFileSync } from "node:fs";
import type { AlwaysLoadConfig, SkillFilterConfig } from "./filter.ts";

const TOP_KEYS = new Set(["alwaysLoad", "projects"]);
const PROJECT_KEYS = new Set(["alwaysLoad"]);

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isStringList = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((x) => typeof x === "string");

/**
 * Strict reader. A missing file is valid and gives the cwd-only default.
 * Anything else that is wrong throws, so pi refuses to start.
 */
export function loadStrictConfig(path: string): AlwaysLoadConfig {
  const config: AlwaysLoadConfig = { alwaysLoad: [], projects: {} };
  if (!existsSync(path)) return config;
  const fail = (detail: string): never => {
    throw new Error(`skill-filter: broken config ${path}: ${detail}. Fix or delete the file.`);
  };

  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    return fail(`cannot read JSON (${(err as Error).message})`);
  }
  if (!isObject(raw)) return fail("the top level must be an object");

  for (const key of Object.keys(raw)) if (!TOP_KEYS.has(key)) fail(`unknown key "${key}"`);
  if (raw.alwaysLoad !== undefined) {
    if (!isStringList(raw.alwaysLoad)) fail(`"alwaysLoad" must be a list of skill names`);
    config.alwaysLoad = raw.alwaysLoad as string[];
  }
  if (raw.projects !== undefined) {
    if (!isObject(raw.projects)) fail(`"projects" must be an object`);
    for (const [project, entry] of Object.entries(raw.projects as Record<string, unknown>)) {
      if (!isObject(entry)) fail(`project "${project}" must be an object`);
      const e = entry as Record<string, unknown>;
      for (const key of Object.keys(e)) if (!PROJECT_KEYS.has(key)) fail(`unknown key "${key}" in project "${project}"`);
      if (e.alwaysLoad !== undefined && !isStringList(e.alwaysLoad)) {
        fail(`"alwaysLoad" in project "${project}" must be a list of skill names`);
      }
      config.projects[project] = { alwaysLoad: (e.alwaysLoad as string[] | undefined) ?? [] };
    }
  }
  return config;
}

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
