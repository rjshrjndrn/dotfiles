/**
 * Text helpers for the skill-filter extension: the pointer line in the
 * system prompt, the skill_search result text, and alwaysLoad names that
 * match no installed skill.
 */
import { describe, it, expect } from "vitest";
import { pointerLine, formatHits, unknownNames } from "../skill-filter-lib/filter.ts";

const HOME = "/home/u";
const skill = (name: string, dir = "/opt/s") => ({ name, filePath: `${dir}/${name}/SKILL.md` });

describe("pointerLine", () => {
  it("returns undefined when nothing is hidden", () => {
    expect(pointerLine([])).toBeUndefined();
  });

  it("names the count and the skill_search tool", () => {
    expect(pointerLine([skill("a"), skill("b")])).toBe(
      "2 skills are hidden in this project. If no listed skill fits the task, " +
        "call skill_search with plain words about the task, then read the SKILL.md it returns.",
    );
  });

  it("uses the singular for one skill", () => {
    expect(pointerLine([skill("a")])).toMatch(/^1 skill is hidden in this project\./);
  });
});

describe("formatHits", () => {
  it("lists each hit with name, score, short path and description", () => {
    const hits = [
      { name: "valen-swing", description: "Swing breakout", filePath: "/home/u/s/valen-swing/SKILL.md", score: 3.214 },
      { name: "earnings-crush", description: "IV crush", filePath: "/opt/s/earnings-crush/SKILL.md", score: 1.5 },
    ];
    expect(formatHits("swing", hits, HOME)).toBe(
      "valen-swing (score 3.21) ~/s/valen-swing/SKILL.md\n  Swing breakout\n" +
        "earnings-crush (score 1.50) /opt/s/earnings-crush/SKILL.md\n  IV crush",
    );
  });

  it("says so when nothing matches", () => {
    expect(formatHits("helm", [], HOME)).toBe('No hidden skill matches "helm". Try other words.');
  });
});

describe("unknownNames", () => {
  it("returns alwaysLoad names that match no skill, in order", () => {
    expect(unknownNames(["dolly", "dolley", "x"], [skill("dolly"), skill("y")])).toEqual(["dolley", "x"]);
  });

  it("returns [] when all names match", () => {
    expect(unknownNames(["a"], [skill("a")])).toEqual([]);
  });
});
