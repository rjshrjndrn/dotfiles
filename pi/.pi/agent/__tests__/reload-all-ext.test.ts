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

const OTHER_PID = 999_999;
let dir: string;
const signalFile = () => join(dir, "reload.signal");

/** Write a signal as another pi instance would (tmp file + rename). */
function signalFromOther(ts = Date.now()) {
  const tmp = join(dir, `.reload.signal.${ts}.tmp`);
  writeFileSync(tmp, JSON.stringify({ pid: OTHER_PID, ts }));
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
  const state = { idle: true };
  const ctx = (mode = "tui") => ({ mode, hasUI: mode !== "print", isIdle: () => state.idle, reload: vi.fn(async () => {}) });
  return { handlers, commands, send, state, ctx };
}

const settle = () => new Promise((r) => setTimeout(r, 150));
const reloadSelf = ["/reload-self", { expandPromptTemplates: true }];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "reload-all-"));
  process.env.PI_RELOAD_ALL_DIR = dir;
});
afterEach(() => {
  delete process.env.PI_RELOAD_ALL_DIR;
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

  it("stops watching after session_shutdown", async () => {
    x.handlers["session_start"]({ reason: "startup" }, x.ctx());
    x.handlers["session_shutdown"]({ reason: "reload" }, x.ctx());
    signalFromOther();
    await settle();
    expect(x.send).not.toHaveBeenCalled();
  });
});
