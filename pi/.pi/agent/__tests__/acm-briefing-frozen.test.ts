/**
 * The project briefing sits in the <acm-context> block near the start of
 * the prompt. It must not change in a session: /reload built it again
 * with new ref counts, and the async build could land after request 1.
 * The briefing seen by the first request is saved and used from then on.
 */
import { describe, it, expect, vi, beforeAll } from "vitest";

vi.mock("@earendil-works/pi-coding-agent", () => ({ estimateTokens: vi.fn(() => 0) }));
vi.mock("@earendil-works/pi-agent-core", () => ({}));
vi.mock("@sinclair/typebox", () => ({
  Type: {
    Object: vi.fn(() => ({})), String: vi.fn(() => ({})), Number: vi.fn(() => ({})),
    Optional: vi.fn((x: any) => x), Array: vi.fn(() => ({})), Union: vi.fn(() => ({})),
    Literal: vi.fn(() => ({})), Boolean: vi.fn(() => ({})),
  },
}));

import registerExtension, { discoverLocalTools } from "../extensions/acm.ts";
import { _resetState } from "../acm-lib/state.ts";
import { join } from "node:path";
import { tmpdir } from "node:os";

const handlers: Record<string, Function> = {};
const appendEntry = vi.fn();
beforeAll(() => {
  registerExtension({
    on: vi.fn((e: string, h: Function) => { handlers[e] = h; }),
    appendEntry, registerTool: vi.fn(), registerCommand: vi.fn(),
  });
});

const dir = join(tmpdir(), `acm-brief-${process.pid}`);
const ctx = (entries: any[]) => ({
  cwd: tmpdir(), // not a git repo: the project bridge stays off
  sessionManager: { getBranch: () => entries, getEntries: () => entries, getSessionDir: () => dir, getSessionId: () => "s1" },
  ui: { notify: vi.fn(), setStatus: vi.fn() },
  getContextUsage: () => ({ percent: 10 }),
});
const firstUser = (out: any[]) => JSON.stringify(out.find((m: any) => m.role === "user"));

describe("project briefing in a session", () => {
  it("is saved at the first request", () => {
    _resetState(); discoverLocalTools([], {});
    handlers["session_start"]({}, ctx([]));
    appendEntry.mockClear();
    handlers["context_with_system"]({ messages: [{ role: "user", content: "hi" }] }, ctx([]));
    expect(appendEntry.mock.calls.some(([t]) => t === "acm-briefing")).toBe(true);
  });

  it("is restored from the session after a reload", () => {
    _resetState(); discoverLocalTools([], {});
    const entries = [{ type: "custom", customType: "acm-briefing", data: { text: "BRIEF-SAVED" } }];
    handlers["session_start"]({}, ctx(entries));
    const out = handlers["context_with_system"]({ messages: [{ role: "user", content: "hi" }] }, ctx(entries)).messages;
    expect(firstUser(out)).toContain("BRIEF-SAVED");
  });
});
