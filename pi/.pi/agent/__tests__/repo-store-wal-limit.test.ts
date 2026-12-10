/**
 * A long-lived store must not keep a large WAL. SQLite resets the WAL
 * after a checkpoint but does not shrink the file unless
 * journal_size_limit is set, so -wal files grew past 100 MB.
 */
import { describe, it, expect, afterAll } from "vitest";
import { RepoStore } from "../acm-lib/repo-store.ts";
import { statSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { tmpdir } from "node:os";

const dir = join(tmpdir(), `acm-wal-limit-${process.pid}`);
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("RepoStore WAL size", () => {
  it("sets journal_size_limit", () => {
    const db = join(dir, "a.db");
    const s = new RepoStore(db);
    s.init();
    const limit = ((s as any).db as DatabaseSync).prepare("PRAGMA journal_size_limit").get() as any;
    expect(limit.journal_size_limit).toBeGreaterThan(0);
    expect(limit.journal_size_limit).toBeLessThanOrEqual(8 * 1024 * 1024);
    s.close();
  });

  it("shrinks the WAL after a reader blocked checkpoints", () => {
    // An open read transaction stops checkpoints, so the WAL grows past the
    // auto-checkpoint size. That is how session WALs reached 100 MB.
    const db = join(dir, "b.db");
    const s = new RepoStore(db);
    s.init();
    const reader = new DatabaseSync(db);
    reader.exec("BEGIN");
    reader.prepare("SELECT count(*) FROM nodes").get();
    const big = "x".repeat(4000);
    for (let i = 0; i < 1200; i++) {
      s.writeEvent({ id: `e${i}`, toolName: "Read", keyTerms: big, eventType: "tool_result",
        files: [], sessionId: "", timestamp: i, summary: "" });
    }
    expect(statSync(`${db}-wal`).size).toBeGreaterThan(4 * 1024 * 1024);
    reader.exec("COMMIT");
    reader.close();
    ((s as any).db as DatabaseSync).exec("PRAGMA wal_checkpoint(PASSIVE)");
    s.writeEvent({ id: "last", toolName: "Read", keyTerms: "y", eventType: "tool_result",
      files: [], sessionId: "", timestamp: 9e9, summary: "" });
    expect(statSync(`${db}-wal`).size).toBeLessThanOrEqual(4 * 1024 * 1024);
    s.close();
  }, 30_000);
});
