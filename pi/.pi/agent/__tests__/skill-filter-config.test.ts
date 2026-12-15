/**
 * Strict skill-filter config. A missing file is valid (cwd-only default).
 * Any broken file throws, so pi refuses to start and names the problem.
 */
import { describe, it, expect } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadStrictConfig } from "../skill-filter-lib/config.ts";
import { alwaysLoadFor } from "../skill-filter-lib/filter.ts";

const dir = mkdtempSync(join(tmpdir(), "skill-filter-strict-"));
const file = (name: string, body: unknown) => {
  const p = join(dir, name);
  writeFileSync(p, typeof body === "string" ? body : JSON.stringify(body));
  return p;
};
const EMPTY = { alwaysLoad: [], projects: {} };

describe("loadStrictConfig: valid", () => {
  it("returns the empty config for a missing file", () => {
    expect(loadStrictConfig(join(dir, "missing.json"))).toEqual(EMPTY);
  });

  it("returns the empty config for {}", () => {
    expect(loadStrictConfig(file("empty.json", {}))).toEqual(EMPTY);
  });

  it("reads global and project alwaysLoad", () => {
    const p = file("full.json", { alwaysLoad: ["omarchy"], projects: { "~/w": { alwaysLoad: ["memory"] } } });
    expect(loadStrictConfig(p)).toEqual({ alwaysLoad: ["omarchy"], projects: { "~/w": { alwaysLoad: ["memory"] } } });
  });

  it("fills a missing project alwaysLoad with []", () => {
    expect(loadStrictConfig(file("bare.json", { projects: { "~/w": {} } }))).toEqual({
      alwaysLoad: [],
      projects: { "~/w": { alwaysLoad: [] } },
    });
  });
});

describe("loadStrictConfig: broken files throw and name the problem", () => {
  const cases: [string, unknown, string][] = [
    ["bad JSON", "{ \"alwaysLoad\": ", "JSON"],
    ["top level is an array", ["x"], "top level"],
    ["top level is null", "null", "top level"],
    ["unknown top-level key", { alwayLoad: ["a"] }, "alwayLoad"],
    ["alwaysLoad is a string", { alwaysLoad: "dolly" }, "alwaysLoad"],
    ["alwaysLoad has a number", { alwaysLoad: [1] }, "alwaysLoad"],
    ["projects is an array", { projects: [] }, "projects"],
    ["project entry is a string", { projects: { "~/w": "x" } }, "~/w"],
    ["old hide key in a project", { projects: { "~/llm-wiki": { hide: ["a"] } } }, "hide"],
    ["project alwaysLoad has a number", { projects: { "~/w": { alwaysLoad: [2] } } }, "~/w"],
  ];

  for (const [label, body, mention] of cases) {
    it(label, () => {
      const p = file(`${label.replace(/\W+/g, "-")}.json`, body);
      expect(() => loadStrictConfig(p)).toThrow(p);
      expect(() => loadStrictConfig(p)).toThrow(mention);
    });
  }

  it("an unreadable path (a folder) throws with the path", () => {
    const p = join(dir, "is-a-dir.json");
    mkdirSync(p);
    expect(() => loadStrictConfig(p)).toThrow(p);
  });
});

describe("alwaysLoadFor", () => {
  const HOME = "/home/u";
  const config = {
    alwaysLoad: ["omarchy", "dolly"],
    projects: {
      "~/llm-wiki": { alwaysLoad: ["memory", "dolly"] },
      "~/llm-wiki/raw/": { alwaysLoad: ["transcript"] },
      "/opt/work": { alwaysLoad: ["x"] },
    },
  };

  it("returns only the global list when no project matches", () => {
    expect(alwaysLoadFor("/tmp", config, HOME)).toEqual(["omarchy", "dolly"]);
  });

  it("adds a matching project list, global first, no duplicates", () => {
    expect(alwaysLoadFor("/home/u/llm-wiki", config, HOME)).toEqual(["omarchy", "dolly", "memory"]);
  });

  it("adds every project entry that contains cwd", () => {
    expect(alwaysLoadFor("/home/u/llm-wiki/raw/x", config, HOME)).toEqual(["omarchy", "dolly", "memory", "transcript"]);
  });

  it("does not match a sibling that only shares a name prefix", () => {
    expect(alwaysLoadFor("/home/u/llm-wiki2", config, HOME)).toEqual(["omarchy", "dolly"]);
  });

  it("accepts absolute project paths", () => {
    expect(alwaysLoadFor("/opt/work/a", config, HOME)).toEqual(["omarchy", "dolly", "x"]);
  });
});
