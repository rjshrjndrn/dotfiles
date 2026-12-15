/**
 * BM25 search over hidden skills: plain-word query in, ranked skills out.
 * Name words count twice; rare words (high IDF) count more than common ones.
 */
import { describe, it, expect } from "vitest";
import { tokenize, buildIndex, searchSkills } from "../skill-filter-lib/search.ts";

const doc = (name: string, description: string) => ({ name, description, filePath: `/s/${name}/SKILL.md` });

describe("tokenize", () => {
  it("lowercases and splits on anything that is not a letter or digit", () => {
    expect(tokenize("Valen-Swing 1h breakout!")).toEqual(["valen", "swing", "1h", "breakout"]);
  });

  it("drops a plural s, but not a double s", () => {
    expect(tokenize("transcripts class")).toEqual(["transcript", "class"]);
  });

  it("drops stop words", () => {
    expect(tokenize("use this for the code")).toEqual(["code"]);
  });
});

describe("searchSkills", () => {
  const index = buildIndex([
    doc("valen-swing", "Run a 1-hour swing breakout strategy with confluences"),
    doc("earnings-crush", "Scan earnings for IV crush with a calendar strategy"),
    doc("validate-change", "Review a code change with direct criticism"),
    doc("memory", "Ingest a session into the wiki"),
    doc("brain-games", "Memory games for children"),
    doc("baoyu-youtube-transcript", "Downloads YouTube video transcripts and subtitles"),
  ]);

  it("ranks the skill with the rare matching word first", () => {
    const r = searchSkills(index, "breakout strategy");
    expect(r[0].name).toBe("valen-swing");
    expect(r.map((x) => x.name)).toContain("earnings-crush");
  });

  it("ranks a name match above a description match", () => {
    expect(searchSkills(index, "memory").map((x) => x.name)).toEqual(["memory", "brain-games"]);
  });

  it("matches a plural in the description with a singular query", () => {
    expect(searchSkills(index, "youtube transcript")[0].name).toBe("baoyu-youtube-transcript");
  });

  it("returns name, description, path and a positive score, best first", () => {
    const r = searchSkills(index, "swing calendar");
    expect(r.length).toBe(2);
    expect(r[0]).toMatchObject({ name: expect.any(String), description: expect.any(String), filePath: expect.stringMatching(/SKILL\.md$/) });
    expect(r[0].score).toBeGreaterThanOrEqual(r[1].score);
    expect(r[1].score).toBeGreaterThan(0);
  });

  it("returns [] when no word matches", () => {
    expect(searchSkills(index, "kubernetes helm")).toEqual([]);
  });

  it("returns [] for a query of stop words only", () => {
    expect(searchSkills(index, "the and for")).toEqual([]);
  });

  it("returns at most 5 results by default and respects a limit", () => {
    const big = buildIndex(Array.from({ length: 8 }, (_, i) => doc(`s${i}`, "common word")));
    expect(searchSkills(big, "common")).toHaveLength(5);
    expect(searchSkills(big, "common", 2)).toHaveLength(2);
  });

  it("orders equal scores by name", () => {
    const tie = buildIndex([doc("b-skill", "same text"), doc("a-skill", "same text")]);
    expect(searchSkills(tie, "same").map((x) => x.name)).toEqual(["a-skill", "b-skill"]);
  });

  it("returns [] for an empty index", () => {
    expect(searchSkills(buildIndex([]), "anything")).toEqual([]);
  });
});
