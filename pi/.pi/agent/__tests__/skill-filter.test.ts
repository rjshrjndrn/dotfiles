/**
 * Per-project skill filter. Hidden skills leave the system prompt but keep
 * their /skill:name command; one pointer line tells the model where to
 * search for them.
 */
import { describe, it, expect } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hideListFor, splitSkills, pointerLine } from "../skill-filter-lib/filter.ts";
import { loadConfig } from "../skill-filter-lib/config.ts";

const HOME = "/home/u";
const skill = (name: string, dir: string) => ({
  name,
  filePath: `${dir}/${name}/SKILL.md`,
  baseDir: `${dir}/${name}`,
});

describe("hideListFor", () => {
  const config = {
    projects: {
      "~/llm-wiki": { hide: ["valen-swing", "earnings-crush"] },
      "~/llm-wiki/raw": { hide: ["omarchy"] },
      "/opt/work": { hide: ["memory"] },
    },
  };

  it("returns the hide list for an exact cwd match, with ~ expanded", () => {
    expect(hideListFor("/home/u/llm-wiki", config, HOME)).toEqual(["valen-swing", "earnings-crush"]);
  });

  it("applies a project entry to its subfolders", () => {
    expect(hideListFor("/home/u/llm-wiki/wiki/concepts", config, HOME)).toEqual(["valen-swing", "earnings-crush"]);
  });

  it("uses the most specific matching project path", () => {
    expect(hideListFor("/home/u/llm-wiki/raw/x", config, HOME)).toEqual(["omarchy"]);
  });

  it("does not match a sibling that only shares a name prefix", () => {
    expect(hideListFor("/home/u/llm-wiki2", config, HOME)).toEqual([]);
  });

  it("accepts absolute project paths", () => {
    expect(hideListFor("/opt/work/a", config, HOME)).toEqual(["memory"]);
  });

  it("returns [] when no project matches", () => {
    expect(hideListFor("/tmp", config, HOME)).toEqual([]);
  });

  it("ignores a trailing slash in the config key", () => {
    expect(hideListFor("/home/u/x", { projects: { "~/x/": { hide: ["a"] } } }, HOME)).toEqual(["a"]);
  });
});

describe("splitSkills", () => {
  const skills = [skill("a", "/s"), skill("b", "/s"), skill("c", "/t")];

  it("moves hidden names out of visible and keeps the original order", () => {
    const { visible, hidden } = splitSkills(skills, ["c", "a"]);
    expect(visible.map((s) => s.name)).toEqual(["b"]);
    expect(hidden.map((s) => s.name)).toEqual(["a", "c"]);
  });

  it("ignores hide names that are not loaded", () => {
    const { visible, hidden } = splitSkills(skills, ["zzz"]);
    expect(visible).toHaveLength(3);
    expect(hidden).toHaveLength(0);
  });

  it("returns the same skill objects, not copies", () => {
    expect(splitSkills(skills, []).visible[0]).toBe(skills[0]);
  });
});

describe("pointerLine", () => {
  it("returns undefined when nothing is hidden", () => {
    expect(pointerLine([], HOME)).toBeUndefined();
  });

  it("gives the count and an rg command over unique, sorted parent folders with ~", () => {
    const hidden = [
      skill("valen-swing", "/home/u/stock/skills"),
      skill("earnings-crush", "/home/u/stock/skills"),
      skill("omarchy-make-app", "/home/u/.agents/skills"),
    ];
    expect(pointerLine(hidden, HOME)).toBe(
      "3 skills are hidden in this project. If no listed skill fits the task, " +
        "search their descriptions with: rg -i '<topic>' ~/.agents/skills ~/stock/skills --glob SKILL.md " +
        "then read the matching SKILL.md.",
    );
  });

  it("uses the singular for one hidden skill", () => {
    expect(pointerLine([skill("a", "/opt/s")], HOME)).toMatch(/^1 skill is hidden in this project\./);
  });
});

describe("loadConfig", () => {
  const dir = mkdtempSync(join(tmpdir(), "skill-filter-"));
  const write = (name: string, body: string) => {
    const p = join(dir, name);
    writeFileSync(p, body);
    return p;
  };

  it("returns an empty config and no warning when the file is missing", () => {
    expect(loadConfig(join(dir, "nope.json"))).toEqual({ config: { projects: {} } });
  });

  it("reads a valid file", () => {
    const p = write("ok.json", JSON.stringify({ projects: { "~/w": { hide: ["a", "b"] } } }));
    expect(loadConfig(p)).toEqual({ config: { projects: { "~/w": { hide: ["a", "b"] } } } });
  });

  it("returns an empty config and a warning with the path for bad JSON", () => {
    const p = write("bad.json", "{ not json");
    const r = loadConfig(p);
    expect(r.config).toEqual({ projects: {} });
    expect(r.warning).toContain(p);
  });

  it("returns an empty config and a warning when projects is not an object", () => {
    const p = write("shape.json", JSON.stringify({ projects: ["x"] }));
    const r = loadConfig(p);
    expect(r.config).toEqual({ projects: {} });
    expect(r.warning).toContain(p);
  });

  it("skips only the entry with a bad hide list and names it", () => {
    const p = write("entry.json", JSON.stringify({ projects: { "~/good": { hide: ["a"] }, "~/bad": { hide: "a" }, "~/nums": { hide: [1] } } }));
    const r = loadConfig(p);
    expect(r.config).toEqual({ projects: { "~/good": { hide: ["a"] } } });
    expect(r.warning).toContain("~/bad");
    expect(r.warning).toContain("~/nums");
  });
});
