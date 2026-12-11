/**
 * Eviction must not write cache files. The session JSONL already holds
 * the full result, and the [cleared:] stub names no file, so nothing
 * could ever read them (24.6K unread files, 53 MB, measured).
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from "vitest";

vi.mock("@earendil-works/pi-coding-agent", () => ({ estimateTokens: vi.fn(() => 0) }));
vi.mock("@earendil-works/pi-agent-core", () => ({}));
vi.mock("@sinclair/typebox", () => ({
  Type: {
    Object: vi.fn(() => ({})), String: vi.fn(() => ({})), Number: vi.fn(() => ({})),
    Optional: vi.fn((x: any) => x), Array: vi.fn(() => ({})), Union: vi.fn(() => ({})),
    Literal: vi.fn(() => ({})), Boolean: vi.fn(() => ({})),
  },
}));

import registerExtension, { discoverLocalTools, getCacheStats } from "../extensions/acm.ts";
import { _resetState, clearSet } from "../acm-lib/state.ts";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const sessionDir = join(tmpdir(), `acm-evict-${process.pid}`);
const handlers: Record<string, Function> = {};

beforeAll(() => {
  registerExtension({
    on: vi.fn((e: string, h: Function) => { handlers[e] = h; }),
    appendEntry: vi.fn(),
    registerTool: vi.fn(),
    registerCommand: vi.fn(),
  });
});

beforeEach(() => {
  _resetState();
  discoverLocalTools([{ name: "Read" }, { name: "web_fetch" }], { cacheTools: ["web_fetch"], clearMinChars: 0 });
  rmSync(sessionDir, { recursive: true, force: true });
});

afterAll(() => rmSync(sessionDir, { recursive: true, force: true }));

describe("auto-clear eviction", () => {
  it("clears an old Read result without writing a cache file", () => {
    const messages: any[] = [
      { role: "user", content: "read A" },
      { role: "assistant", content: [{ type: "toolCall", id: "tc1", name: "Read", arguments: { path: "/a.ts" } }] },
      { role: "toolResult", toolCallId: "tc1", toolName: "Read", content: [{ type: "text", text: "A".repeat(5000) }] },
    ];
    for (let i = 0; i < 4; i++) {
      messages.push({ role: "user", content: `pad ${i}` });
      messages.push({ role: "assistant", content: [{ type: "text", text: "ok" }] });
    }
    const branch = messages.map((m, i) => ({ type: "message", id: `e${i}`, message: m }));
    handlers["context_with_system"]({ messages }, {
      sessionManager: { getBranch: () => branch, getEntries: () => [], getSessionDir: () => sessionDir },
      ui: { notify: vi.fn(), setStatus: vi.fn() },
      getContextUsage: () => ({ percent: 10 }),
    });
    expect(clearSet.has("tc1")).toBe(true);
    expect(getCacheStats(sessionDir).files).toBe(0);
  });
});
