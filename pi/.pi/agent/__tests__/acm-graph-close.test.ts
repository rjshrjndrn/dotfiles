/**
 * The session graph must be closed at shutdown and before a re-init.
 * Before, re-init dropped the old RepoStore without close(), so its WAL
 * was never checkpointed (100+ MB -wal files measured) and the handle leaked.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";

vi.mock("@earendil-works/pi-coding-agent", () => ({ estimateTokens: vi.fn(() => 0) }));
vi.mock("@earendil-works/pi-agent-core", () => ({}));
vi.mock("@sinclair/typebox", () => ({
  Type: {
    Object: vi.fn(() => ({})), String: vi.fn(() => ({})), Number: vi.fn(() => ({})),
    Optional: vi.fn((x: any) => x), Array: vi.fn(() => ({})), Union: vi.fn(() => ({})),
    Literal: vi.fn(() => ({})), Boolean: vi.fn(() => ({})),
  },
}));

import registerExtension from "../extensions/acm.ts";
import { initGraph, insertToolResult, isGraphReady, closeGraph } from "../acm-lib/graph.ts";
import { existsSync, statSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const dir = join(tmpdir(), `acm-graph-close-${process.pid}`);
const handlers: Record<string, Function> = {};

beforeAll(() => {
  registerExtension({
    on: vi.fn((e: string, h: Function) => { handlers[e] = h; }),
    appendEntry: vi.fn(), registerTool: vi.fn(), registerCommand: vi.fn(),
  });
});
afterAll(async () => { await closeGraph(); rmSync(dir, { recursive: true, force: true }); });

const walSize = (db: string) => (existsSync(`${db}-wal`) ? statSync(`${db}-wal`).size : 0);

describe("session graph lifecycle", () => {
  it("re-init closes the previous store and checkpoints its WAL", async () => {
    const a = join(dir, "a", "acm.db");
    await initGraph(a);
    await insertToolResult({ id: "t1", toolName: "Read", keyTerms: "x", filePaths: ["/f"], timestamp: 1 });
    expect(walSize(a)).toBeGreaterThan(0);
    await initGraph(join(dir, "b", "acm.db"));
    expect(walSize(a)).toBe(0);
  });

  it("session_shutdown closes the graph", async () => {
    await initGraph(join(dir, "c", "acm.db"));
    expect(isGraphReady()).toBe(true);
    await handlers["session_shutdown"]({}, {});
    expect(isGraphReady()).toBe(false);
  });
});
