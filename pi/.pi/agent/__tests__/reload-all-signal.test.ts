import { describe, it, expect } from "vitest";
import { encodeSignal, parseSignal, decide, type Self } from "../reload-all-lib/signal.ts";

/**
 * Reload-all signal behavior
 *
 * One pi instance writes {pid, ts} to a shared file. Every other pi
 * instance reads it and decides alone what to do:
 * - a bad or empty file is ignored (no crash, no reload)
 * - the sender ignores its own signal (it reloads itself directly)
 * - only interactive TUI instances react; subagents (json) and
 *   print runs ignore it, so a reload never cuts a running task
 * - a signal with ts <= lastSeenTs is ignored: one write can fire
 *   several fs events, and a signal from before startup is old
 * - an idle instance reloads now; a busy one defers to agent_settled
 * - kind tells what to do: "reload" (default, old signals) or "restart";
 *   from is the sender's session file, so its restarted copy finds its report
 */

const self = (o: Partial<Self> = {}): Self => ({ pid: 100, lastSeenTs: 0, mode: "tui", idle: true, ...o });

describe("parseSignal", () => {
  it("reads back what encodeSignal wrote", () => {
    const sig = { pid: 42, ts: 1000, kind: "restart" as const, from: "/s/a.jsonl" };
    expect(parseSignal(encodeSignal(sig))).toEqual(sig);
  });

  it("reads a signal with no kind as a reload", () => {
    expect(parseSignal('{"pid":42,"ts":1000}')).toEqual({ pid: 42, ts: 1000, kind: "reload" });
  });

  it("reads an unknown kind as a reload", () => {
    expect(parseSignal('{"pid":42,"ts":1000,"kind":"explode"}')?.kind).toBe("reload");
  });

  it.each(["", "   ", "not json", "{}", '{"pid":"x","ts":1}', '{"pid":1}', "null", "[1,2]"])(
    "returns null for bad input %j",
    (text) => expect(parseSignal(text)).toBeNull(),
  );
});

describe("decide", () => {
  const sig = { pid: 7, ts: 50, kind: "reload" as const };

  it("ignores a missing signal", () => {
    expect(decide(null, self())).toBe("ignore");
  });

  it("ignores its own signal", () => {
    expect(decide({ ...sig, pid: 100 }, self())).toBe("ignore");
  });

  it.each(["json", "print", "rpc"])("ignores the signal in %s mode", (mode) => {
    expect(decide(sig, self({ mode }))).toBe("ignore");
  });

  it("ignores a signal it has already seen", () => {
    expect(decide(sig, self({ lastSeenTs: 50 }))).toBe("ignore");
    expect(decide(sig, self({ lastSeenTs: 60 }))).toBe("ignore");
  });

  it("reloads now when idle", () => {
    expect(decide(sig, self({ lastSeenTs: 49 }))).toBe("reload-now");
  });

  it("defers when busy", () => {
    expect(decide(sig, self({ idle: false }))).toBe("defer");
  });
});
