/**
 * pi sends session_shutdown for quit, reload, new, resume and fork. Only
 * quit ends the process. On the others a no-session conversation can keep
 * [cached: /tmp/...] stubs whose files are the only full copy.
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
import { writeCacheFile, removeEphemeralCache } from "../acm-lib/cache.ts";
import { existsSync } from "node:fs";

const handlers: Record<string, Function> = {};
beforeAll(() => {
  registerExtension({
    on: vi.fn((e: string, h: Function) => { handlers[e] = h; }),
    appendEntry: vi.fn(), registerTool: vi.fn(), registerCommand: vi.fn(),
  });
});
afterAll(() => removeEphemeralCache());

describe("session_shutdown without a session dir", () => {
  for (const reason of ["reload", "new", "resume", "fork"]) {
    it(`keeps the temp cache on ${reason}`, async () => {
      const p = writeCacheFile("", "web_fetch", `tc-${reason}`, "x".repeat(300));
      await handlers["session_shutdown"]({ type: "session_shutdown", reason }, {});
      expect(existsSync(p)).toBe(true);
    });
  }

  it("removes the temp cache on quit", async () => {
    const p = writeCacheFile("", "web_fetch", "tc-quit", "x".repeat(300));
    await handlers["session_shutdown"]({ type: "session_shutdown", reason: "quit" }, {});
    expect(existsSync(p)).toBe(false);
  });
});
