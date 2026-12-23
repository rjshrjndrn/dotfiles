import { describe, it, expect } from "vitest";
import { upsertBlock, cleanBlock } from "../adhoc-commands-lib/task-log/diary.ts";

/**
 * Diary file rules (other pi sessions write the same file):
 * - No file: the file is the block.
 * - A top-level task line with "[<id>](" exists: replace that line and its
 *   indented lines. All other text stays byte-for-byte the same.
 * - Else append the block after one empty line.
 * - "[OR-42](" must not match "[OR-4202](".
 * - An id that is only on an indented sub-line of another task is not a match.
 *
 * cleanBlock: the model reply can have a code fence or text around the block.
 * Keep the lines from the first "- [ ]"/"- [x]" line on. Fail if that line has
 * no link to the id.
 */

const B = (id: string, s = "new") => `- [ ] ${s} [${id}](https://linear.app/openreplay/issue/${id})\n    - done`;

describe("upsertBlock", () => {
  it("creates the content when there is no file", () => {
    expect(upsertBlock(null, "OR-1", B("OR-1"))).toBe(B("OR-1") + "\n");
  });

  it("appends after one empty line", () => {
    const file = "# 2026-12-23\n\n- [x] other [OR-2](u)\n";
    expect(upsertBlock(file, "OR-1", B("OR-1"))).toBe(file + "\n" + B("OR-1") + "\n");
  });

  it("adds the missing newline before it appends", () => {
    expect(upsertBlock("text", "OR-1", B("OR-1"))).toBe("text\n\n" + B("OR-1") + "\n");
  });

  it("does not add a second empty line", () => {
    expect(upsertBlock("text\n\n", "OR-1", B("OR-1"))).toBe("text\n\n" + B("OR-1") + "\n");
  });

  it("replaces the block in place and keeps the other text", () => {
    const head = "# day\n\n- [ ] a [OR-2](u)\n    - keep\n\n";
    const old = "- [ ] old [OR-1](u)\n    - old 1\n        - old 1.1\n    - [ ] old 2\n";
    const tail = "\n- [x] b [OR-3](u)\n    - keep too\n";
    expect(upsertBlock(head + old + tail, "OR-1", B("OR-1"))).toBe(head + B("OR-1") + "\n" + tail);
  });

  it("matches the link-first form of older entries", () => {
    const file = "- [x] [OR-1](u) old title\n    - x\n";
    expect(upsertBlock(file, "OR-1", B("OR-1"))).toBe(B("OR-1") + "\n");
  });

  it("does not match an id that is a prefix of another id", () => {
    const file = "- [ ] x [OR-4202](u)\n";
    expect(upsertBlock(file, "OR-42", B("OR-42"))).toBe(file + "\n" + B("OR-42") + "\n");
  });

  it("does not match an indented sub-line of another task", () => {
    const file = "- [ ] parent [OR-9](u)\n    - [ ] [OR-1](u) sub\n";
    expect(upsertBlock(file, "OR-1", B("OR-1"))).toBe(file + "\n" + B("OR-1") + "\n");
  });
});

describe("cleanBlock", () => {
  it("removes a code fence and text around the block", () => {
    const reply = "Here it is:\n```markdown\n" + B("OR-1") + "\n```\n";
    expect(cleanBlock(reply, "OR-1")).toEqual({ ok: true, block: B("OR-1") });
  });

  it("fails when the task line has no link to the id", () => {
    expect(cleanBlock("- [ ] something [OR-2](u)", "OR-1").ok).toBe(false);
  });

  it("fails when there is no task line", () => {
    expect(cleanBlock("sorry", "OR-1").ok).toBe(false);
  });
});
