import { describe, it, expect } from "vitest";
import { logLabel, view, type LogData } from "../adhoc-commands-lib/task-log/view.ts";
import type { Activity } from "../omp-lib/line.ts";

/**
 * /task-log shows one line that goes from "…" to "✓" or "✗".
 * Entries are append only, so a run writes 2 entries: start and end.
 * - Start entry: shows the live state of its run. No live state (reload, crash): hidden.
 * - End entry: hidden while its run is live (the start line shows it). After reload: shown.
 * - Old entry without phase: shown as before.
 */

const pending: Activity = { tool: "Logging task", label: "", time: 1, status: "pending" };
const ok: Activity = { tool: "Logged task", label: "+OR-1", time: 1, status: "ok", durationMs: 900 };
const start: LogData = { run: "r1", phase: "start", tool: "Logging task", label: "", time: 1, status: "pending" };
const end: LogData = { run: "r1", phase: "end", ...ok };

describe("view", () => {
  it("start entry shows the live pending state", () => {
    expect(view(start, new Map([["r1", pending]]))).toEqual(pending);
  });

  it("start entry shows the live result when the run ends", () => {
    expect(view(start, new Map([["r1", ok]]))).toEqual(ok);
  });

  it("end entry is hidden while its run is live", () => {
    expect(view(end, new Map([["r1", ok]]))).toBeUndefined();
  });

  it("after reload the start entry is hidden and the end entry is shown", () => {
    expect(view(start, new Map())).toBeUndefined();
    expect(view(end, new Map())).toMatchObject(ok);
  });

  it("live state of an other run does not change the entry", () => {
    expect(view(start, new Map([["r2", ok]]))).toBeUndefined();
    expect(view(end, new Map([["r2", ok]]))).toMatchObject(ok);
  });

  it("old entry without phase is shown as before", () => {
    expect(view(ok as LogData, new Map())).toEqual(ok);
  });
});

/** The label says in words which blocks are new and which changed: no "+" or "~" marks. */
describe("logLabel", () => {
  it("only new blocks", () => {
    expect(logLabel(["OR-1", "pi docs"], [])).toBe("added: OR-1, pi docs");
  });

  it("only changed blocks", () => {
    expect(logLabel([], ["pi /task-log command"])).toBe("updated: pi /task-log command");
  });

  it("new and changed blocks", () => {
    expect(logLabel(["OR-1"], ["OR-2", "OR-3"])).toBe("added: OR-1 · updated: OR-2, OR-3");
  });

  it("no blocks gives an empty label", () => {
    expect(logLabel([], [])).toBe("");
  });
});
