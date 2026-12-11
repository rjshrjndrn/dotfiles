/**
 * pi clones the messages before every context hook (runner.js
 * structuredClone), so a stub is rebuilt from the original result each
 * request. It must come out the same every time:
 *  - the id must come from the branch, not from a map only tools fill
 *    (it went "id: ?" -> "id: e3" after acm_status ran)
 *  - the slide path must not write stubs into the session's own objects
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";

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
import { _resetState, clearSet, setActiveSlide, toolCallIdToEntryId } from "../acm-lib/state.ts";
import { join } from "node:path";
import { tmpdir } from "node:os";

const handlers: Record<string, Function> = {};

beforeAll(() => {
  registerExtension({
    on: vi.fn((e: string, h: Function) => { handlers[e] = h; }),
    appendEntry: vi.fn(), registerTool: vi.fn(), registerCommand: vi.fn(),
  });
});

beforeEach(() => {
  _resetState();
  setActiveSlide(null);
  discoverLocalTools([{ name: "bash" }], {});
});

function session() {
  const msgs: any[] = [
    { role: "user", content: "run it" },
    { role: "assistant", content: [{ type: "thinking", thinking: "plan" }, { type: "toolCall", id: "tc1", name: "bash", arguments: { command: "ls" } }] },
    { role: "toolResult", toolCallId: "tc1", toolName: "bash", content: [{ type: "text", text: "payload ".repeat(400) }] },
  ];
  for (let i = 0; i < 4; i++) msgs.push({ role: "user", content: `pad ${i}` }, { role: "assistant", content: [{ type: "text", text: "ok" }] });
  // A system entry first, as pi 1.9.0 stores it; it is not in event.messages.
  const branch = [
    { type: "message", id: "sys", message: { role: "system", content: "sys" } },
    ...msgs.map((m, i) => ({ type: "message", id: `e${i}`, message: m })),
  ];
  return { msgs, branch };
}

const ctxOf = (branch: any[]) => ({
  sessionManager: { getBranch: () => branch, getEntries: () => branch, getSessionDir: () => join(tmpdir(), `acm-ssl-${process.pid}`) },
  ui: { notify: vi.fn(), setStatus: vi.fn() },
  getContextUsage: () => ({ percent: 10 }),
});

/** One request: pi hands the hook a fresh clone of the session messages. */
const request = (msgs: any[], branch: any[]) =>
  handlers["context_with_system"]({ messages: structuredClone(msgs) }, ctxOf(branch)).messages;

const stubOf = (out: any[]) => out.find((m: any) => m.toolCallId === "tc1").content[0].text;

describe("cleared stub across requests", () => {
  it("names the real entry id from the first request", () => {
    const { msgs, branch } = session();
    const out = request(msgs, branch);
    expect(clearSet.has("tc1")).toBe(true);
    expect(stubOf(out)).toContain("id: e2 |");
  });

  it("is the same before and after the tool mapping fills in", () => {
    const { msgs, branch } = session();
    const first = stubOf(request(msgs, branch));
    toolCallIdToEntryId.set("tc1", "e2");
    expect(stubOf(request(msgs, branch))).toBe(first);
  });

  it("does not write stubs or strip thinking in the session objects on the slide path", () => {
    const { msgs, branch } = session();
    // Slid view needs 9+ user messages (summary + run it + 8 pads) so the
    // stepped window has moved past "run it".
    for (let i = 4; i < 8; i++) {
      const u = { role: "user", content: `pad ${i}` }, a = { role: "assistant", content: [{ type: "text", text: "ok" }] };
      msgs.push(u, a);
      branch.push({ type: "message", id: `p${i}u`, message: u }, { type: "message", id: `p${i}a`, message: a });
    }
    setActiveSlide({ cutoffEntryId: "e0", summary: "s" });
    const before = JSON.stringify(branch);
    const out = request(msgs, branch);
    expect(stubOf(out).startsWith("[cleared: ")).toBe(true);
    expect(JSON.stringify(branch)).toBe(before);
  });
});
