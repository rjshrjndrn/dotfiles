/**
 * /reload-all extension wiring.
 *
 * Uses a real temp dir and real fs.watch: one write can fire more than
 * one fs event, and that is the case the extension must survive.
 * PI_RELOAD_ALL_DIR points the extension at the temp dir.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mkdtempSync, writeFileSync, renameSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import register from "../extensions/reload-all.ts";

/** The restart reads /proc/<ppid>/comm and starts a detached helper; both are faked. */
const fake = vi.hoisted(() => ({ parent: "zsh", events: [] as string[], spawned: [] as any[], setup: [] as any[] }));
vi.mock("node:fs", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs")>();
  const readFileSync = ((path: any, ...rest: any[]) =>
    /^\/proc\/\d+\/comm$/.test(String(path)) ? `${fake.parent}\n` : (real.readFileSync as any)(path, ...rest)) as typeof real.readFileSync;
  return { ...real, readFileSync };
});
vi.mock("node:child_process", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:child_process")>()),
  spawn: (cmd: string, args: string[], opts: object) => {
    fake.events.push("spawn");
    const child = { unref: vi.fn() };
    fake.spawned.push({ cmd, args, opts, child });
    return child;
  },
  execFileSync: (cmd: string, args: string[]) => {
    fake.events.push("setup");
    fake.setup.push([cmd, ...args]);
    return "";
  },
}));

const OTHER_PID = 999_999;
let dir: string;
const signalFile = () => join(dir, "reload.signal");

/** Write a signal as another pi instance would (tmp file + rename). */
function signalFromOther(ts = Date.now(), kind?: "reload" | "restart") {
  const tmp = join(dir, `.reload.signal.${ts}.tmp`);
  writeFileSync(tmp, JSON.stringify({ pid: OTHER_PID, ts, kind }));
  renameSync(tmp, signalFile());
}

function load() {
  const handlers: Record<string, Function> = {};
  const commands: Record<string, { handler: Function }> = {};
  const send = vi.fn();
  register({
    on: (e: string, fn: Function) => { handlers[e] = fn; },
    registerCommand: (name: string, def: any) => { commands[name] = def; },
    sendUserMessage: send,
  } as any);
  const state = { idle: true, sessionFile: undefined as string | undefined };
  const notify = vi.fn();
  const ctx = (mode = "tui") => ({
    mode,
    hasUI: mode !== "print",
    cwd: "/work",
    isIdle: () => state.idle,
    reload: vi.fn(async () => {}),
    shutdown: vi.fn(() => fake.events.push("shutdown")),
    sessionManager: { getSessionFile: () => state.sessionFile },
    ui: { notify },
  });
  return { handlers, commands, send, state, ctx, notify };
}

const settle = () => new Promise((r) => setTimeout(r, 150));
const reloadSelf = ["/reload-self", { expandPromptTemplates: true }];

const savedPane = process.env.TMUX_PANE;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "reload-all-"));
  process.env.PI_RELOAD_ALL_DIR = dir;
  process.env.TMUX_PANE = "%7";
  Object.assign(fake, { parent: "zsh", events: [], spawned: [], setup: [] });
});
afterEach(() => {
  delete process.env.PI_RELOAD_ALL_DIR;
  if (savedPane === undefined) delete process.env.TMUX_PANE;
  else process.env.TMUX_PANE = savedPane;
  rmSync(dir, { recursive: true, force: true });
});

describe("/reload-all (sender)", () => {
  it("writes its pid and a timestamp, then reloads itself once", async () => {
    const x = load();
    const c = x.ctx();
    const before = Date.now();
    await x.commands["reload-all"].handler("", c);
    const sig = JSON.parse(readFileSync(signalFile(), "utf8"));
    expect(sig.pid).toBe(process.pid);
    expect(sig.ts).toBeGreaterThanOrEqual(before);
    expect(c.reload).toHaveBeenCalledTimes(1);
  });

  it("/reload-self reloads the instance", async () => {
    const x = load();
    const c = x.ctx();
    await x.commands["reload-self"].handler("", c);
    expect(c.reload).toHaveBeenCalledTimes(1);
  });
});

const restartSelf = ["/restart-self", { expandPromptTemplates: true }];
const logEntries = () => {
  try {
    return readFileSync(join(dir, "restart.log"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  } catch {
    return [];
  }
};
/** A session file that exists on disk. */
function sessionFile(): string {
  const file = join(dir, "session.jsonl");
  writeFileSync(file, "");
  return file;
}

describe("/restart-self", () => {
  it("in a shell pane: logs restart, starts the helper detached, then shuts down", async () => {
    const x = load();
    x.state.sessionFile = sessionFile();
    const c = x.ctx();
    await x.commands["restart-self"].handler("", c);
    expect(fake.spawned).toHaveLength(1);
    const [{ cmd, args, opts, child }] = fake.spawned;
    expect(cmd).toBe("sh");
    expect(args[0]).toBe("-c");
    expect(args[1]).toContain(`send-keys -t '%7' ' pi --session '\\''${x.state.sessionFile}'\\''' Enter`);
    expect(opts).toMatchObject({ detached: true, stdio: "ignore" });
    expect(child.unref).toHaveBeenCalled();
    expect(fake.events).toEqual(["spawn", "shutdown"]);
    expect(logEntries()).toEqual([{ pid: process.pid, pane: "%7", action: "restart" }]);
  });

  it("as the pane command: sets remain-on-exit before the shutdown", async () => {
    fake.parent = "tmux: server";
    const x = load();
    x.state.sessionFile = sessionFile();
    await x.commands["restart-self"].handler("", x.ctx());
    expect(fake.setup).toEqual([["tmux", "set", "-p", "-t", "%7", "remain-on-exit", "on"]]);
    expect(fake.events).toEqual(["setup", "spawn", "shutdown"]);
    expect(fake.spawned[0].args[1]).toContain("respawn-pane");
  });

  it("starts a new session when the session file is not on disk", async () => {
    const x = load();
    x.state.sessionFile = join(dir, "not-written-yet.jsonl");
    await x.commands["restart-self"].handler("", x.ctx());
    expect(fake.spawned[0].args[1]).toContain("send-keys -t '%7' ' pi' Enter");
  });

  // pi runs extension commands at once, also while the agent streams, and a busy
  // pi does not exit on shutdown(). A helper started then can time out (300 s)
  // and leave the pane dead.
  it("busy: starts nothing, logs wait once, then one /restart-self after agent_settled", async () => {
    fake.parent = "tmux: server";
    const x = load();
    x.state.sessionFile = sessionFile();
    x.state.idle = false;
    await x.commands["restart-self"].handler("", x.ctx());
    await x.commands["restart-self"].handler("", x.ctx());
    expect(fake.events).toEqual([]);
    expect(logEntries()).toEqual([{ pid: process.pid, pane: "%7", action: "wait" }]);
    expect(x.notify).toHaveBeenCalledWith(expect.stringContaining("after the agent run"), "info");
    x.state.idle = true;
    x.handlers["agent_settled"]({}, x.ctx());
    expect(x.send).toHaveBeenCalledTimes(1);
    expect(x.send).toHaveBeenCalledWith(...restartSelf);
  });

  it("skips under nvim: warns, logs skip, and keeps running", async () => {
    fake.parent = "nvim";
    const x = load();
    x.state.sessionFile = sessionFile();
    const c = x.ctx();
    await x.commands["restart-self"].handler("", c);
    expect(fake.events).toEqual([]);
    expect(x.notify).toHaveBeenCalledWith(expect.stringContaining("parent nvim"), "warning");
    expect(logEntries()).toEqual([{ pid: process.pid, pane: "%7", action: "skip", reason: "parent nvim" }]);
  });
});

describe("/restart-all (sender)", () => {
  it("clears the log, writes a restart signal with its session file, then restarts itself", async () => {
    writeFileSync(join(dir, "restart.log"), '{"pid":1,"action":"restart"}\n');
    const x = load();
    x.state.sessionFile = sessionFile();
    await x.commands["restart-all"].handler("", x.ctx());
    const sig = JSON.parse(readFileSync(signalFile(), "utf8"));
    expect(sig).toMatchObject({ pid: process.pid, kind: "restart", from: x.state.sessionFile });
    expect(logEntries()).toEqual([{ pid: process.pid, pane: "%7", action: "restart" }]);
    expect(fake.events).toEqual(["spawn", "shutdown"]);
  });

  it("busy: writes the signal, but restarts itself only after agent_settled", async () => {
    const x = load();
    x.state.sessionFile = sessionFile();
    x.state.idle = false;
    await x.commands["restart-all"].handler("", x.ctx());
    expect(JSON.parse(readFileSync(signalFile(), "utf8"))).toMatchObject({ pid: process.pid, kind: "restart" });
    expect(fake.events).toEqual([]);
    expect(logEntries()).toEqual([{ pid: process.pid, pane: "%7", action: "wait" }]);
    x.state.idle = true;
    x.handlers["agent_settled"]({}, x.ctx());
    expect(x.send).toHaveBeenCalledWith(...restartSelf);
  });

  it("reports the summary 3 s after the restarted copy starts", async () => {
    vi.useFakeTimers();
    try {
      const x = load();
      x.state.sessionFile = sessionFile();
      writeFileSync(signalFile(), JSON.stringify({ pid: OTHER_PID, ts: Date.now(), kind: "restart", from: x.state.sessionFile }));
      writeFileSync(
        join(dir, "restart.log"),
        '{"pid":1,"pane":"%1","action":"restart"}\n{"pid":2,"pane":"%2","action":"skip","reason":"parent nvim"}\n',
      );
      x.handlers["session_start"]({ reason: "startup" }, x.ctx());
      expect(x.notify).not.toHaveBeenCalled();
      vi.advanceTimersByTime(3000);
      expect(x.notify).toHaveBeenCalledWith("restart-all: 1 restarted, 1 skipped (%2: parent nvim)", "info");
      x.handlers["session_shutdown"]({ reason: "quit" }, x.ctx());
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ["another session", { from: "/other.jsonl" }],
    ["an old signal", { ts: Date.now() - 120_000 }],
    ["a reload signal", { kind: "reload" }],
  ])("does not report for %s", async (_name, override) => {
    vi.useFakeTimers();
    try {
      const x = load();
      x.state.sessionFile = sessionFile();
      const sig = { pid: OTHER_PID, ts: Date.now(), kind: "restart", from: x.state.sessionFile, ...override };
      writeFileSync(signalFile(), JSON.stringify(sig));
      x.handlers["session_start"]({ reason: "startup" }, x.ctx());
      vi.advanceTimersByTime(5000);
      expect(x.notify).not.toHaveBeenCalled();
      x.handlers["session_shutdown"]({ reason: "quit" }, x.ctx());
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("receiver", () => {
  let x: ReturnType<typeof load>;
  beforeEach(() => { x = load(); });
  afterEach(() => x.handlers["session_shutdown"]?.({ reason: "quit" }, x.ctx()));

  it("idle: one signal gives exactly one /reload-self", async () => {
    x.handlers["session_start"]({ reason: "startup" }, x.ctx());
    signalFromOther();
    await vi.waitFor(() => expect(x.send).toHaveBeenCalledWith(...reloadSelf));
    await settle();
    expect(x.send).toHaveBeenCalledTimes(1);
  });

  it("idle: a repeated fs event for the same signal does not reload twice", async () => {
    x.handlers["session_start"]({ reason: "startup" }, x.ctx());
    const ts = Date.now();
    signalFromOther(ts);
    await vi.waitFor(() => expect(x.send).toHaveBeenCalledTimes(1));
    writeFileSync(signalFile(), JSON.stringify({ pid: OTHER_PID, ts }));
    await settle();
    expect(x.send).toHaveBeenCalledTimes(1);
  });

  it("busy: waits for agent_settled, then reloads once for many signals", async () => {
    x.state.idle = false;
    x.handlers["session_start"]({ reason: "startup" }, x.ctx());
    signalFromOther(Date.now());
    await settle();
    signalFromOther(Date.now() + 1);
    await settle();
    expect(x.send).not.toHaveBeenCalled();
    x.state.idle = true;
    x.handlers["agent_settled"]({}, x.ctx());
    x.handlers["agent_settled"]({}, x.ctx());
    expect(x.send).toHaveBeenCalledTimes(1);
    expect(x.send).toHaveBeenCalledWith(...reloadSelf);
  });

  it("ignores a signal that existed before startup", async () => {
    signalFromOther();
    x.handlers["session_start"]({ reason: "reload" }, x.ctx());
    await settle();
    x.handlers["agent_settled"]({}, x.ctx());
    expect(x.send).not.toHaveBeenCalled();
  });

  it.each(["json", "print"])("ignores signals in %s mode", async (mode) => {
    x.handlers["session_start"]({ reason: "startup" }, x.ctx(mode));
    signalFromOther();
    await settle();
    expect(x.send).not.toHaveBeenCalled();
  });

  it("idle: a restart signal gives one /restart-self", async () => {
    x.handlers["session_start"]({ reason: "startup" }, x.ctx());
    signalFromOther(Date.now(), "restart");
    await vi.waitFor(() => expect(x.send).toHaveBeenCalledWith(...restartSelf));
    await settle();
    expect(x.send).toHaveBeenCalledTimes(1);
  });

  it("busy: logs wait, then one /restart-self after agent_settled, and restart wins over reload", async () => {
    x.state.idle = false;
    x.handlers["session_start"]({ reason: "startup" }, x.ctx());
    signalFromOther(Date.now(), "restart");
    await settle();
    signalFromOther(Date.now() + 1, "reload");
    await settle();
    expect(x.send).not.toHaveBeenCalled();
    expect(logEntries()).toEqual([{ pid: process.pid, pane: "%7", action: "wait" }]);
    x.state.idle = true;
    x.handlers["agent_settled"]({}, x.ctx());
    expect(x.send).toHaveBeenCalledTimes(1);
    expect(x.send).toHaveBeenCalledWith(...restartSelf);
  });

  it("stops watching after session_shutdown", async () => {
    x.handlers["session_start"]({ reason: "startup" }, x.ctx());
    x.handlers["session_shutdown"]({ reason: "reload" }, x.ctx());
    signalFromOther();
    await settle();
    expect(x.send).not.toHaveBeenCalled();
  });
});
