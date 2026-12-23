import { describe, it, expect } from "vitest";
import { parseArgs } from "../adhoc-commands-lib/task-log/id.ts";

/**
 * /task-log [OR-id] [note]
 * - No argument: log all tasks of the session. Never an error.
 * - First argument is a Linear id (any case): log only that task. The rest is a note.
 * - Other text: a note for all tasks.
 */

describe("parseArgs", () => {
  it("no argument means all tasks", () => {
    expect(parseArgs("")).toEqual({ note: "" });
    expect(parseArgs("   ")).toEqual({ note: "" });
  });

  it("takes the id and the rest as note", () => {
    expect(parseArgs("OR-4202 tests pass")).toEqual({
      id: "OR-4202",
      url: "https://linear.app/openreplay/issue/OR-4202",
      note: "tests pass",
    });
  });

  it("accepts a lowercase id", () => {
    expect(parseArgs("or-4202")).toMatchObject({ id: "OR-4202", note: "" });
  });

  it("treats other text as a note for all tasks", () => {
    expect(parseArgs("fixed the probe")).toEqual({ note: "fixed the probe" });
  });
});
