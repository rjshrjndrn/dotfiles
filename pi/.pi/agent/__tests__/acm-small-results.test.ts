/**
 * A stub must not be larger than the result it replaces. Small results
 * stay as they are. Intercepted results that already hold a [cached:]
 * stub did not shrink, so they must not count as cleared or as saved.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";

vi.mock("@earendil-works/pi-coding-agent", () => ({ estimateTokens: vi.fn((m: any) => JSON.stringify(m).length / 4) }));
vi.mock("@earendil-works/pi-agent-core", () => ({}));
vi.mock("@sinclair/typebox", () => ({
  Type: {
    Object: vi.fn(() => ({})), String: vi.fn(() => ({})), Number: vi.fn(() => ({})),
    Optional: vi.fn((x: any) => x), Array: vi.fn(() => ({})), Union: vi.fn(() => ({})),
    Literal: vi.fn(() => ({})), Boolean: vi.fn(() => ({})),
  },
}));

import registerExtension, { discoverLocalTools } from "../extensions/acm.ts";
import { _resetState, clearSet, acmState } from "../acm-lib/state.ts";
import { join } from "node:path";
import { tmpdir } from "node:os";

const handlers: Record<string, Function> = {};
beforeAll(() => {
  registerExtension({
    on: vi.fn((e: string, h: Function) => { handlers[e] = h; }),
    appendEntry: vi.fn(), registerTool: vi.fn(), registerCommand: vi.fn(),
  });
});
beforeEach(() => { _resetState(); discoverLocalTools([{ name: "bash" }], {}); });

function session(results: Array<[string, string]>) {
  const msgs: any[] = [{ role: "user", content: "run it" }];
  for (const [id, text] of results) {
    msgs.push({ role: "assistant", content: [{ type: "toolCall", id, name: "bash", arguments: { command: "ls" } }] });
    msgs.push({ role: "toolResult", toolCallId: id, toolName: "bash", content: [{ type: "text", text }] });
  }
  for (let i = 0; i < 4; i++) msgs.push({ role: "user", content: `pad ${i}` }, { role: "assistant", content: [{ type: "text", text: "ok" }] });
  const branch = msgs.map((m, i) => ({ type: "message", id: `e${i}`, message: m }));
  return { msgs, branch };
}

const request = (msgs: any[], branch: any[]) => handlers["context_with_system"]({ messages: structuredClone(msgs) }, {
  sessionManager: { getBranch: () => branch, getEntries: () => branch, getSessionDir: () => join(tmpdir(), `acm-small-${process.pid}`) },
  ui: { notify: vi.fn(), setStatus: vi.fn() },
  getContextUsage: () => ({ percent: 10 }),
}).messages;

const textOf = (out: any[], id: string) => out.find((m: any) => m.toolCallId === id).content[0].text;

describe("auto-clear of small and frozen results", () => {
  it("leaves a small result as it is", () => {
    const { msgs, branch } = session([["small", "ok\n"], ["big", "payload ".repeat(200)]]);
    const out = request(msgs, branch);
    expect(textOf(out, "small")).toBe("ok\n");
    expect(clearSet.has("small")).toBe(false);
    expect(textOf(out, "big").startsWith("[cleared: bash")).toBe(true);
  });

  it("does not count an intercepted [cached:] stub as cleared or saved", () => {
    const cached = "[cached: /tmp/x/.acm/cache/bash-c1.md | bash | a b]\n---preview---\n" + "z".repeat(900);
    const { msgs, branch } = session([["c1", cached]]);
    const out = request(msgs, branch);
    expect(textOf(out, "c1")).toBe(cached);
    expect(clearSet.has("c1")).toBe(false);
    expect(acmState.totalTokensSaved).toBe(0);
  });
});
