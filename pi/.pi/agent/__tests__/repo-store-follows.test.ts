/**
 * Events are not chained with follows edges. Nothing read the chain, and
 * keeping it right cost a lookup per write and an in-memory map that
 * broke at every restart.
 */
import { describe, it, expect } from "vitest";
import { RepoStore } from "../acm-lib/repo-store.ts";
import type { DatabaseSync } from "node:sqlite";

const ev = (id: string, ts: number) => ({
  id, toolName: "Read", keyTerms: id, eventType: "tool_result",
  files: [], sessionId: "s1", timestamp: ts, summary: "",
});

describe("RepoStore writes", () => {
  it("add no follows edges", () => {
    const s = new RepoStore(":memory:");
    s.init();
    s.writeEvent(ev("a", 1));
    s.writeEvent(ev("b", 2));
    s.writeEvent(ev("c", 3));
    const db = (s as any).db as DatabaseSync;
    expect((db.prepare("SELECT count(*) c FROM edges WHERE rel = 'follows'").get() as any).c).toBe(0);
  });
});
