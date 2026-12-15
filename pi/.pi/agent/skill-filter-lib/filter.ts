// Pure logic for the per-project skill filter. No pi imports: unit-testable.
import { realpathSync } from "node:fs";
import type { SearchHit } from "./search.ts";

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

/** alwaysLoad names that match no installed skill (likely a typo or a skill missing on this machine). */
export function unknownNames(names: string[], skills: SkillLike[]): string[] {
  const known = new Set(skills.map((s) => s.name));
  return names.filter((n) => !known.has(n));
}

/** One line that tells the model how to find hidden skills. */
export function pointerLine(hidden: SkillLike[]): string | undefined {
  if (hidden.length === 0) return undefined;
  const count = hidden.length === 1 ? "1 skill is" : `${hidden.length} skills are`;
  return (
    `${count} hidden in this project. If no listed skill fits the task, ` +
    `call skill_search with plain words about the task, then read the SKILL.md it returns.`
  );
}

/** Text result of the skill_search tool. */
export function formatHits(query: string, hits: SearchHit[], home: string): string {
  if (hits.length === 0) return `No hidden skill matches "${query}". Try other words.`;
  return hits
    .map((h) => `${h.name} (score ${h.score.toFixed(2)}) ${shortenHome(h.filePath, home)}\n  ${h.description}`)
    .join("\n");
}
