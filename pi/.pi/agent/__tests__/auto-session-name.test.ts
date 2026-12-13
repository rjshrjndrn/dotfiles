/**
 * The name_session nudge must not touch the system prompt. A changed
 * system prompt is sent for one run only, so prompt 2 had different
 * bytes and re-wrote the whole prompt cache (about 19k tokens per
 * session). It also dropped sections that later handlers add, such as
 * <codemode>. The nudge goes in as a hidden message, once.
 */
import { describe, it, expect, vi } from "vitest";

vi.mock("typebox", () => ({ Type: { Object: vi.fn(() => ({})), String: vi.fn(() => ({})) } }));
import register from "../extensions/auto-session-name.ts";

function load(name?: string, registerTool = vi.fn()) {
  const handlers: Record<string, Function> = {};
  register({
    on: vi.fn((e: string, h: Function) => { handlers[e] = h; }),
    registerTool,
    getSessionName: () => name,
    setSessionName: vi.fn(),
  } as any);
  const start = () => handlers["before_agent_start"]?.({ systemPrompt: "SYS", messageType: "user", prompt: "hi" }, {});
  return start;
}

describe("name_session nudge", () => {
  it("is a hidden message, not a system prompt change", () => {
    const r = load()();
    expect(r.systemPrompt).toBeUndefined();
    expect(r.message.display).toBe(false);
    expect(r.message.content).toContain("name_session");
  });

  it("is sent once", () => {
    const start = load();
    start();
    expect(start()).toBeUndefined();
  });

  it("is not sent when the session has a name", () => {
    expect(load("acm fixes")()).toBeUndefined();
  });

  // A subagent child runs with --no-session: a name is never saved, and the
  // nudge made a child with a tool allowlist write about the missing tool.
  it("a subagent child gets no tool and no nudge", () => {
    vi.stubEnv("PI_SUBAGENT", "1");
    const registerTool = vi.fn();
    expect(load(undefined, registerTool)()).toBeUndefined();
    expect(registerTool).not.toHaveBeenCalled();
    vi.unstubAllEnvs();
  });
});
