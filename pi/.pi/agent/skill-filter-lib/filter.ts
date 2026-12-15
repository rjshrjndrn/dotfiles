// Pure logic for the per-project skill filter. No pi imports: unit-testable.
import { realpathSync } from "node:fs";
import { dirname } from "node:path";

export interface SkillFilterConfig {
  projects: Record<string, { hide: string[] }>;
}

export interface AlwaysLoadConfig {
  alwaysLoad: string[];
  projects: Record<string, { alwaysLoad: string[] }>;
}

export interface SkillLike {
  name: string;
  filePath: string;
}

function expandHome(p: string, home: string): string {
  const full = p === "~" ? home : p.startsWith("~/") ? home + p.slice(1) : p;
  return full.length > 1 ? full.replace(/\/+$/, "") : full;
}

function shortenHome(p: string, home: string): string {
  return p === home ? "~" : p.startsWith(home + "/") ? "~" + p.slice(home.length) : p;
}

/** Hide list of the most specific project path equal to cwd or a parent of it. */
export function hideListFor(cwd: string, config: SkillFilterConfig, home: string): string[] {
  let best: { len: number; hide: string[] } | undefined;
  for (const [key, entry] of Object.entries(config.projects)) {
    const root = expandHome(key, home);
    const matches = cwd === root || cwd.startsWith(root.endsWith("/") ? root : root + "/");
    if (matches && (!best || root.length > best.len)) best = { len: root.length, hide: entry.hide };
  }
  return best ? best.hide : [];
}

function realOrSelf(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
}

function isInside(path: string, root: string): boolean {
  return path === root || path.startsWith(root.endsWith("/") ? root : root + "/");
}

/** cwd-only rule: listed when the raw or real skill path is inside the raw or real cwd, or the name is in alwaysLoad. */
export function selectSkills<T extends SkillLike>(skills: T[], cwd: string, alwaysLoad: string[]): { visible: T[]; hidden: T[] } {
  const roots = [...new Set([cwd, realOrSelf(cwd)])];
  const keep = new Set(alwaysLoad);
  const listed = (s: T) =>
    keep.has(s.name) || [s.filePath, realOrSelf(s.filePath)].some((p) => roots.some((r) => isInside(p, r)));
  return { visible: skills.filter(listed), hidden: skills.filter((s) => !listed(s)) };
}

/** Global alwaysLoad plus every project entry that equals or contains cwd. */
export function alwaysLoadFor(cwd: string, config: AlwaysLoadConfig, home: string): string[] {
  const names = [...config.alwaysLoad];
  for (const [key, entry] of Object.entries(config.projects)) {
    if (isInside(cwd, expandHome(key, home))) names.push(...entry.alwaysLoad);
  }
  return [...new Set(names)];
}

export function splitSkills<T extends SkillLike>(skills: T[], hide: string[]): { visible: T[]; hidden: T[] } {
  const set = new Set(hide);
  return {
    visible: skills.filter((s) => !set.has(s.name)),
    hidden: skills.filter((s) => set.has(s.name)),
  };
}

/** One line that tells the model where hidden skills live. */
export function pointerLine(hidden: SkillLike[], home: string): string | undefined {
  if (hidden.length === 0) return undefined;
  const dirs = [...new Set(hidden.map((s) => shortenHome(dirname(dirname(s.filePath)), home)))].sort();
  const count = hidden.length === 1 ? "1 skill is" : `${hidden.length} skills are`;
  return (
    `${count} hidden in this project. If no listed skill fits the task, ` +
    `search their descriptions with: rg -i '<topic>' ${dirs.join(" ")} --glob SKILL.md ` +
    `then read the matching SKILL.md.`
  );
}
