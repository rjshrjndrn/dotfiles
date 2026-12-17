/**
 * Skill selection for a lean start: a skill is listed only when its name is
 * in alwaysLoad. All other skills are hidden, also skills inside the work
 * dir; the model finds them with skill_search.
 */
import { describe, it, expect } from "vitest";
import { selectSkills } from "../skill-filter-lib/filter.ts";

const skill = (name: string, filePath = `/w/proj/.pi/skills/${name}/SKILL.md`) => ({ name, filePath });
const names = (r: { visible: { name: string }[]; hidden: { name: string }[] }) => ({
  visible: r.visible.map((s) => s.name),
  hidden: r.hidden.map((s) => s.name),
});

describe("selectSkills", () => {
  it("hides every skill when alwaysLoad is empty, also skills inside cwd", () => {
    const skills = [skill("inside"), skill("outside", "/g/skills/outside/SKILL.md")];
    expect(names(selectSkills(skills, []))).toEqual({ visible: [], hidden: ["inside", "outside"] });
  });

  it("lists a skill when its name is in alwaysLoad", () => {
    const skills = [skill("dolly"), skill("other")];
    expect(names(selectSkills(skills, ["dolly"]))).toEqual({ visible: ["dolly"], hidden: ["other"] });
  });

  it("keeps the original order and returns the same objects", () => {
    const a = skill("a");
    const b = skill("b");
    const c = skill("c");
    const r = selectSkills([a, b, c], ["c", "a"]);
    expect(r.visible).toEqual([a, c]);
    expect(r.visible[0]).toBe(a);
    expect(r.hidden).toEqual([b]);
  });
});
