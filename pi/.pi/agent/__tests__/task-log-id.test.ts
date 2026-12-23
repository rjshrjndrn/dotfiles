import { describe, it, expect } from "vitest";
import { resolveTaskId } from "../adhoc-commands-lib/task-log/id.ts";

/**
 * /task-log [OR-id] [note]
 *
 * - The first argument wins when it is a Linear id (any case). The rest is a note.
 * - Else the newest assistant "**EFF**" line gives the id: the LAST OR id on that
 *   line, because the EFF path goes from parent to the current sub-issue.
 * - Only the newest EFF line counts. If it has no id, fail: never fall back to an
 *   older effort, because that logs the wrong task.
 * - Text that is not an id is a note.
 */

const URL = (id: string) => `https://linear.app/openreplay/issue/${id}`;

describe("resolveTaskId", () => {
  it("takes the id from the argument, and the rest as note", () => {
    expect(resolveTaskId("OR-4202 tests pass", [])).toEqual({ ok: true, id: "OR-4202", note: "tests pass", url: URL("OR-4202") });
  });

  it("accepts a lowercase id", () => {
    const r = resolveTaskId("or-4202", []);
    expect(r).toMatchObject({ ok: true, id: "OR-4202", note: "" });
  });

  it("uses the last id on the newest EFF line", () => {
    const texts = [
      "**EFF** OR-4196 → dedicated → OR-4199\n\nold",
      "**EFF** OR-4196 → FOSS/EE → OR-4202 triage\n\nnew",
    ];
    expect(resolveTaskId("", texts)).toMatchObject({ ok: true, id: "OR-4202" });
  });

  it("ignores ids outside the EFF line", () => {
    const texts = ["**EFF** OR-4196 → FOSS\n\nsee OR-9999 and OR-1"];
    expect(resolveTaskId("", texts)).toMatchObject({ ok: true, id: "OR-4196" });
  });

  it("fails when the newest EFF line has no id, even if an older one has", () => {
    const texts = ["**EFF** OR-4202 work", "**EFF** pi self-improvement → `/task-log`"];
    const r = resolveTaskId("", texts);
    expect(r.ok).toBe(false);
  });

  it("fails when there is no EFF line", () => {
    expect(resolveTaskId("", ["hello"]).ok).toBe(false);
  });

  it("treats a non-id argument as a note and still finds the EFF id", () => {
    expect(resolveTaskId("fixed the probe", ["**EFF** OR-4198 probe"])).toEqual({
      ok: true,
      id: "OR-4198",
      note: "fixed the probe",
      url: URL("OR-4198"),
    });
  });
});
