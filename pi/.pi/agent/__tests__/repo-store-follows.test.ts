/**
 * Re-writing an existing event must not add a follows edge. Before, every
 * slide re-inserted old results, so each re-write added a duplicate edge
 * and a back edge from the chain head to the old node (cycles in the chain).
 */
import { describe, it, expect } from "vitest";
import { RepoStore } from "../acm-lib/repo-store.ts";
import type { DatabaseSync } from "node:sqlite";

const ev = (id: string, ts: number) => ({
  id, toolName: "Read", keyTerms: id, eventType: "tool_result",
  files: [], sessionId: "", timestamp: ts, summary: "",
});

function follows(s: RepoStore): string[] {
  const db = (s as any).db as DatabaseSync;
  return (db.prepare("SELECT src, dst FROM edges WHERE rel = 'follows' ORDER BY rowid").all() as any[])
    .map((r) => `${r.src}->${r.dst}`);
}

describe("RepoStore follows chain", () => {
  it("adds no edge when an existing event is written again", () => {
    const s = new RepoStore(":memory:");
    s.init();
    s.writeEvent(ev("a", 1));
    s.writeEvent(ev("b", 2));
    s.writeEvent(ev("a", 1));
    s.writeEvent(ev("b", 2));
    expect(follows(s)).toEqual(["a->b"]);
  });

  it("links the next new event to the last new event", () => {
    const s = new RepoStore(":memory:");
    s.init();
    s.writeEvent(ev("a", 1));
    s.writeEvent(ev("b", 2));
    s.writeEvent(ev("a", 1));
    s.writeEvent(ev("c", 3));
    expect(follows(s)).toEqual(["a->b", "b->c"]);
  });
});
