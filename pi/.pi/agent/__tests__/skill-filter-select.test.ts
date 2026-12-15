/**
 * cwd-only skill selection: a skill is listed only when its file is inside
 * the work dir (raw or real path), or when its name is in alwaysLoad.
 * Uses a real temp tree with symlinks, no mocks.
 */
import { describe, it, expect, beforeAll } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { selectSkills } from "../skill-filter-lib/filter.ts";

let T: string;
const skillAt = (name: string, dir: string) => ({ name, filePath: join(dir, name, "SKILL.md") });
const mk = (dir: string, name: string) => {
  mkdirSync(join(dir, name), { recursive: true });
  writeFileSync(join(dir, name, "SKILL.md"), `---\nname: ${name}\n---\n`);
};

beforeAll(() => {
  T = realpathSync(mkdtempSync(join(tmpdir(), "skill-select-")));
  mk(join(T, "proj/.pi/skills"), "inside");
  mk(join(T, "proj2/skills"), "sib");
  mk(join(T, "global/skills"), "outside");
  mk(join(T, "dot/pi/.pi/agent/skills"), "linked");
  mk(join(T, "shared/skills"), "ext");
  mkdirSync(join(T, "home"), { recursive: true });
  symlinkSync(join(T, "dot/pi/.pi"), join(T, "home/.pi"));
  symlinkSync(join(T, "shared/skills/ext"), join(T, "proj/.pi/skills/ext"));
});

const names = (r: { visible: { name: string }[]; hidden: { name: string }[] }) => ({
  visible: r.visible.map((s) => s.name),
  hidden: r.hidden.map((s) => s.name),
});

describe("selectSkills", () => {
  it("lists skills inside cwd and hides the others", () => {
    const skills = [
      skillAt("inside", join(T, "proj/.pi/skills")),
      skillAt("outside", join(T, "global/skills")),
    ];
    expect(names(selectSkills(skills, join(T, "proj"), []))).toEqual({ visible: ["inside"], hidden: ["outside"] });
  });

  it("hides a sibling folder that only shares a name prefix", () => {
    const skills = [skillAt("sib", join(T, "proj2/skills"))];
    expect(names(selectSkills(skills, join(T, "proj"), []))).toEqual({ visible: [], hidden: ["sib"] });
  });

  it("lists a skill whose raw path is outside but real path is inside cwd", () => {
    const skills = [skillAt("linked", join(T, "home/.pi/agent/skills"))];
    expect(names(selectSkills(skills, join(T, "dot"), []))).toEqual({ visible: ["linked"], hidden: [] });
  });

  it("lists a skill inside the real path of a symlinked cwd", () => {
    const skills = [skillAt("linked", join(T, "dot/pi/.pi/agent/skills"))];
    expect(names(selectSkills(skills, join(T, "home/.pi/agent"), []))).toEqual({ visible: ["linked"], hidden: [] });
  });

  it("lists a skill symlinked into the project even when its real path is outside", () => {
    const skills = [skillAt("ext", join(T, "proj/.pi/skills"))];
    expect(names(selectSkills(skills, join(T, "proj"), []))).toEqual({ visible: ["ext"], hidden: [] });
  });

  it("hides a skill in a parent of cwd", () => {
    const skills = [skillAt("inside", join(T, "proj/.pi/skills"))];
    expect(names(selectSkills(skills, join(T, "proj/src"), []))).toEqual({ visible: [], hidden: ["inside"] });
  });

  it("lists an outside skill when its name is in alwaysLoad", () => {
    const skills = [skillAt("outside", join(T, "global/skills"))];
    expect(names(selectSkills(skills, join(T, "proj"), ["outside"]))).toEqual({ visible: ["outside"], hidden: [] });
  });

  it("does not throw for paths that do not exist", () => {
    const skills = [skillAt("ghost", join(T, "nope/skills")), skillAt("ghost2", join(T, "proj/nope"))];
    expect(names(selectSkills(skills, join(T, "proj"), []))).toEqual({ visible: ["ghost2"], hidden: ["ghost"] });
  });

  it("keeps the original order and returns the same objects", () => {
    const a = skillAt("outside", join(T, "global/skills"));
    const b = skillAt("inside", join(T, "proj/.pi/skills"));
    const c = skillAt("sib", join(T, "proj2/skills"));
    const r = selectSkills([a, b, c], join(T, "proj"), []);
    expect(r.visible).toEqual([b]);
    expect(r.visible[0]).toBe(b);
    expect(r.hidden.map((s) => s.name)).toEqual(["outside", "sib"]);
  });
});
