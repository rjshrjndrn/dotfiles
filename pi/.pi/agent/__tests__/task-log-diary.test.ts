import { describe, it, expect } from "vitest";
import { applyBlocks, blockKey, parseBlocks } from "../adhoc-commands-lib/task-log/diary.ts";

/**
 * The model reply holds only the blocks to add or update, or NONE.
 *
 * parseBlocks: a block starts at a top-level "- [ ] " / "- [x] " line and holds
 * the indented lines under it. Fences, empty lines and other text are dropped.
 *
 * blockKey: the first "[OR-n](" link on the first line, else the first line
 * without its box. Thus "[ ]" -> "[x]" still matches.
 *
 * applyBlocks (on a fresh read of the file; other pi sessions write it too):
 * - a top-level block with the same key: replace it in place
 * - else: append after one empty line
 * - all other text stays byte-for-byte the same
 * - "[OR-42](" must not match "[OR-4202](", and an indented sub-line is not a match
 */

const B = (id: string, s = "new") => `- [ ] ${s} [${id}](https://linear.app/openreplay/issue/${id})\n    - done`;

describe("parseBlocks", () => {
  it("returns no blocks for NONE", () => {
    expect(parseBlocks("NONE")).toEqual([]);
    expect(parseBlocks("  NONE\n")).toEqual([]);
  });

  it("splits several blocks and drops fences and text", () => {
    const reply = "Here:\n```markdown\n" + B("OR-1") + "\n\n" + B("OR-2") + "\n- [x] no id task\n    - x\n```\nbye";
    expect(parseBlocks(reply)).toEqual([B("OR-1"), B("OR-2"), "- [x] no id task\n    - x"]);
  });

  it("returns no blocks when there is no task line", () => {
    expect(parseBlocks("sorry")).toEqual([]);
  });
});

describe("blockKey", () => {
  it("uses the first OR link", () => {
    expect(blockKey("- [ ] x [OR-7](u) [OR-8](u)")).toBe("OR-7");
    expect(blockKey("- [x] [OR-1](u) link-first form")).toBe("OR-1");
  });

  it("uses the first line without its box when there is no id", () => {
    expect(blockKey("- [x] task-log command\n    - a")).toBe("task-log command");
    expect(blockKey("- [ ] task-log command")).toBe("task-log command");
  });
});

describe("applyBlocks", () => {
  it("creates the content when there is no file", () => {
    expect(applyBlocks(null, [B("OR-1"), B("OR-2")])).toEqual({
      content: B("OR-1") + "\n\n" + B("OR-2") + "\n",
      added: ["OR-1", "OR-2"],
      updated: [],
    });
  });

  it("appends after one empty line", () => {
    const file = "# day\n\n- [x] other [OR-2](u)\n";
    expect(applyBlocks(file, [B("OR-1")]).content).toBe(file + "\n" + B("OR-1") + "\n");
    expect(applyBlocks("text", [B("OR-1")]).content).toBe("text\n\n" + B("OR-1") + "\n");
    expect(applyBlocks("text\n\n", [B("OR-1")]).content).toBe("text\n\n" + B("OR-1") + "\n");
  });

  it("replaces the block in place and keeps the other text", () => {
    const head = "# day\n\n- [ ] a [OR-2](u)\n    - keep\n\n";
    const old = "- [ ] old [OR-1](u)\n    - old 1\n        - old 1.1\n    - [ ] old 2\n";
    const tail = "\n- [x] b [OR-3](u)\n    - keep too\n";
    expect(applyBlocks(head + old + tail, [B("OR-1")])).toEqual({
      content: head + B("OR-1") + "\n" + tail,
      added: [],
      updated: ["OR-1"],
    });
  });

  it("matches a block without id by its first line, also when the box changes", () => {
    const file = "- [ ] task-log command\n    - old\n";
    expect(applyBlocks(file, ["- [x] task-log command\n    - new"])).toEqual({
      content: "- [x] task-log command\n    - new\n",
      added: [],
      updated: ["task-log command"],
    });
  });

  it("does not match an id that is a prefix of another id", () => {
    const file = "- [ ] x [OR-4202](u)\n";
    expect(applyBlocks(file, [B("OR-42")]).added).toEqual(["OR-42"]);
  });

  it("does not match an indented sub-line of another task", () => {
    const file = "- [ ] parent [OR-9](u)\n    - [ ] [OR-1](u) sub\n";
    expect(applyBlocks(file, [B("OR-1")]).content).toBe(file + "\n" + B("OR-1") + "\n");
  });

  it("does not count a block that is the same as the file", () => {
    const file = B("OR-1") + "\n";
    expect(applyBlocks(file, [B("OR-1")])).toEqual({ content: file, added: [], updated: [] });
  });
});
