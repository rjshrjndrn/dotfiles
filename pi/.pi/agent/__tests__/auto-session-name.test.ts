/**
 * Session naming must not touch the main conversation.
 *
 * - No nudge: a nudge put a name_session call between the answer and the
 *   last message, and sometimes the last message held only the <next> tag.
 *   The user then saw no answer on the first prompt.
 * - The tool description stays byte for byte the same: tools are the first
 *   part of the cached prefix, so a change re-writes the whole cache.
 * - A separate haiku request names the session in the background, like
 *   opencode and OMP do.
 */
import { describe, it, expect, vi, afterEach } from "vitest";

vi.mock("typebox", () => ({ Type: { Object: vi.fn(() => ({})), String: vi.fn(() => ({})) } }));
import register from "../extensions/auto-session-name.ts";

const HAIKU = { provider: "anthropic", id: "claude-haiku-4-5" };

function reply(text: string) {
  return { role: "assistant", content: [{ type: "text", text }], stopReason: "stop" };
}

function load(opts: { name?: string; complete?: (...a: any[]) => any; auth?: boolean; model?: any } = {}) {
  const handlers: Record<string, Function> = {};
  let name = opts.name;
  const registerTool = vi.fn();
  const commands: Record<string, any> = {};
  const setSessionName = vi.fn((n: string) => { name = n; });
  const complete = vi.fn(opts.complete ?? (async () => reply("auth token expiry")));
  const find = vi.fn(() => ("model" in opts ? opts.model : HAIKU));
  const notify = vi.fn();
  const branch: any[] = [];
  const ctx = {
    modelRegistry: { find, hasConfiguredAuth: vi.fn(() => opts.auth ?? true), complete },
    sessionManager: { getBranch: () => branch },
    ui: { notify },
  };
  register({
    on: vi.fn((e: string, h: Function) => { handlers[e] = h; }),
    registerTool,
    registerCommand: vi.fn((n: string, c: any) => { commands[n] = c; }),
    getSessionName: () => name,
    setSessionName,
  } as any);
  const start = (prompt = "the retry queue drops jobs when redis restarts") =>
    handlers["before_agent_start"]?.({ systemPrompt: "SYS", messageType: "user", prompt }, ctx);
  const rename = (n: string) => { name = n; };
  const user = (text: string) =>
    branch.push({ type: "message", message: { role: "user", content: [{ type: "text", text }] } });
  const run = () => commands["name-session"].handler("", ctx);
  return { start, complete, find, setSessionName, registerTool, rename, commands, user, run, notify, branch };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

afterEach(() => vi.unstubAllEnvs());

describe("name_session tool", () => {
  // Tools are the first part of the cached prefix: any change re-writes the
  // whole prompt cache. "Call this after your first response" made the model
  // call it on turn 1 after the haiku name was set (R28).
  it("keeps the tool description byte for byte (prompt cache)", () => {
    const { registerTool } = load();
    expect(registerTool.mock.calls[0][0].description).toBe(
      "Set a 2-3 word topic name for this session. " +
        "Use this only when the user asks to name, rename, or retitle the session. " +
        "Focus on WHAT the work is about (subject/area), not what the user asked to do. " +
        "Examples: 'auth token expiry', 'settings dark mode', 'db connection pool'.",
    );
  });
});

describe("session title from a haiku request", () => {
  it("adds no nudge message and does not change the system prompt", () => {
    expect(load().start()).toBeUndefined();
  });

  it("returns before the haiku request ends", () => {
    const { start, complete } = load({ complete: () => new Promise(() => {}) });
    expect(start()).toBeUndefined();
    expect(complete).toHaveBeenCalledTimes(1);
  });

  it("asks claude-haiku-4-5 to name the first message as data", async () => {
    const { start, complete, find, setSessionName } = load();
    start("fix the flaky upload test");
    await flush();
    expect(find).toHaveBeenCalledWith("anthropic", "claude-haiku-4-5");
    const [model, context] = complete.mock.calls[0];
    expect(model).toBe(HAIKU);
    expect(context.systemPrompt).toMatch(/not .*answer/i);
    expect(context.messages[0].content[0].text).toContain("<message>\nfix the flaky upload test\n</message>");
    expect(setSessionName).toHaveBeenCalledWith("auth token expiry");
  });

  it("sends at most 2000 characters of the message", async () => {
    const { start, complete } = load();
    start("x".repeat(5000));
    await flush();
    const text: string = complete.mock.calls[0][1].messages[0].content[0].text;
    expect(text).toContain("x".repeat(2000));
    expect(text).not.toContain("x".repeat(2001));
  });

  it("skips a greeting and names the session on the next real prompt", async () => {
    const { start, complete } = load();
    for (const g of ["hi", "Hello!", "ok thanks", "?", "  "]) start(g);
    await flush();
    expect(complete).not.toHaveBeenCalled();
    start("add dark mode to settings");
    await flush();
    expect(complete).toHaveBeenCalledTimes(1);
  });

  it("makes only one request per session", async () => {
    const { start, complete } = load();
    start("first real task");
    start("second real task");
    await flush();
    expect(complete).toHaveBeenCalledTimes(1);
  });

  it("makes no request when the session has a name", async () => {
    const { start, complete } = load({ name: "acm fixes" });
    start();
    await flush();
    expect(complete).not.toHaveBeenCalled();
  });

  it("cleans the title: first line, no label, quotes or end period", async () => {
    const { start, setSessionName } = load({ complete: async () => reply('\n  Title: "Redis retry queue."  \nmore text') });
    start();
    await flush();
    expect(setSessionName).toHaveBeenCalledWith("Redis retry queue");
  });

  it("cuts a long title to 60 characters", async () => {
    const { start, setSessionName } = load({ complete: async () => reply("word ".repeat(40)) });
    start();
    await flush();
    expect(setSessionName.mock.calls[0][0].length).toBeLessThanOrEqual(60);
  });

  it("keeps the name that the user set while the request ran", async () => {
    let finish!: (v: any) => void;
    const { start, setSessionName, rename } = load({ complete: () => new Promise((r) => { finish = r; }) });
    start();
    rename("my own name");
    finish(reply("auth token expiry"));
    await flush();
    expect(setSessionName).not.toHaveBeenCalled();
  });

  it.each([
    ["a thrown error", async () => { throw new Error("boom"); }],
    ["an error result", async () => ({ role: "assistant", content: [], stopReason: "error", errorMessage: "401" })],
    ["an empty reply", async () => reply("   ")],
  ])("gives no name and no error on %s", async (_label, complete) => {
    const { start, setSessionName } = load({ complete });
    expect(() => start()).not.toThrow();
    await flush();
    expect(setSessionName).not.toHaveBeenCalled();
  });

  it("makes no request when haiku is missing or has no auth", async () => {
    for (const opts of [{ model: undefined }, { auth: false }]) {
      const { start, complete } = load(opts);
      start();
      await flush();
      expect(complete).not.toHaveBeenCalled();
    }
  });

  // A subagent child runs with --no-session: a name is never saved.
  it("a subagent child gets no tool and makes no request", async () => {
    vi.stubEnv("PI_SUBAGENT", "1");
    const { start, complete, registerTool } = load();
    expect(start()).toBeUndefined();
    await flush();
    expect(complete).not.toHaveBeenCalled();
    expect(registerTool).not.toHaveBeenCalled();
  });
});

describe("/name-session command", () => {
  it("is registered", () => {
    expect(load().commands["name-session"]?.description).toBeTruthy();
  });

  it("names the session from the first and latest user message, over the old name", async () => {
    const { user, run, complete, setSessionName, notify } = load({ name: "old name" });
    user("fix the flaky upload test");
    user("middle message");
    user("now move the s3 bucket to eu-west-1");
    await run();
    const text: string = complete.mock.calls[0][1].messages[0].content[0].text;
    expect(text).toContain("fix the flaky upload test");
    expect(text).toContain("now move the s3 bucket to eu-west-1");
    expect(text).not.toContain("middle message");
    // Live run: "now a new topic: nginx logs" was named "git worktrees".
    expect(text).toMatch(/<latest>\nnow move the s3 bucket to eu-west-1\n<\/latest>/);
    // Haiku A/B, 9 runs each: this wording named the moved topic 6/6 and
    // kept a follow-up on the first topic 3/3. "Name the first task" got 3/6.
    expect(text).toMatch(/Name the task that the latest message works on\./);
    expect(text).toMatch(/If it starts a different subject, name only the new subject\./);
    expect(setSessionName).toHaveBeenCalledWith("auth token expiry");
    expect(notify).toHaveBeenCalledWith(expect.stringContaining("auth token expiry"), "info");
  });

  it("sends at most 2000 characters", async () => {
    const { user, run, complete } = load();
    user("a".repeat(3000));
    user("b".repeat(3000));
    await run();
    const text: string = complete.mock.calls[0][1].messages[0].content[0].text;
    const sent = (text.match(/a{10,}|b{10,}/g) ?? []).join("").length;
    expect(sent).toBeLessThanOrEqual(2000);
    expect(text).toContain("b");
  });

  it("warns and makes no request when there are no user messages", async () => {
    const { run, complete, notify } = load();
    await run();
    expect(complete).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledWith(expect.any(String), "warning");
  });

  it("warns and keeps the name when the request fails", async () => {
    const { user, run, setSessionName, notify } = load({ name: "old name", complete: async () => { throw new Error("boom"); } });
    user("fix the flaky upload test");
    await run();
    expect(setSessionName).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledWith(expect.any(String), "warning");
  });
});
