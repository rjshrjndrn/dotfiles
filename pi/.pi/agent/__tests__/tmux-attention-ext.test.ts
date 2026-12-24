/**
 * tmux-attention extension wiring.
 *
 * PI_TMUX_BIN points at a real temp script that logs its arguments, so the
 * test runs real processes. The first call sleeps, to prove that calls stay
 * in order.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import register from "../extensions/tmux-attention.ts";

let dir: string;
const logFile = () => join(dir, "calls.log");
const calls = () => (existsSync(logFile()) ? readFileSync(logFile(), "utf8").trim().split("\n") : []);

function load(mode = "tui") {
  const handlers: Record<string, Function> = {};
  const commands: Record<string, { handler: Function }> = {};
  register({
    on: (e: string, fn: Function) => { handlers[e] = fn; },
    registerCommand: (name: string, opts: { handler: Function }) => { commands[name] = opts; },
  } as any);
  const notes: string[] = [];
  const ctx = { mode, hasUI: mode === "tui", cwd: "/work", ui: { notify: (m: string) => { notes.push(m); } } };
  const fire = (e: string, event: object = {}) => handlers[e]?.({ type: e, ...event }, ctx);
  const run = (name: string, args: string) => commands[name]?.handler(args, ctx);
  return { handlers, fire, run, notes };
}

const saved = { pane: process.env.TMUX_PANE, bin: process.env.PI_TMUX_BIN };
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "tmux-attention-"));
  const bin = join(dir, "pi-tmux.sh");
  writeFileSync(bin, `#!/usr/bin/env bash\n[[ $3 == start ]] && sleep 0.2\necho "$*" >> "${logFile()}"\n`);
  chmodSync(bin, 0o755);
  process.env.PI_TMUX_BIN = bin;
  process.env.TMUX_PANE = "%7";
});
afterEach(() => {
  for (const [k, v] of [["TMUX_PANE", saved.pane], ["PI_TMUX_BIN", saved.bin]] as const) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(dir, { recursive: true, force: true });
});

describe("tmux-attention", () => {
  it("sends each pi state to its pane, in order", async () => {
    const { fire } = load();
    fire("session_start", { reason: "startup" });
    fire("agent_start");
    fire("ui_prompt_start", { reason: "ui_prompt", kind: "confirm", title: "Allow rm?" });
    fire("ui_prompt_end", { reason: "ui_prompt" });
    fire("agent_settled");
    await fire("session_shutdown", { reason: "quit" });
    expect(calls()).toEqual([
      "state %7 start",
      "state %7 running",
      "state %7 prompt Allow rm?",
      "state %7 running",
      "state %7 done",
      "state %7 exit",
    ]);
  });

  it("sends start and exit around a reload, so a done state stays (R2)", async () => {
    const { fire } = load();
    fire("agent_settled");
    await fire("session_shutdown", { reason: "reload" });
    fire("session_start", { reason: "reload" });
    await fire("session_shutdown", { reason: "quit" });
    expect(calls()).toEqual(["state %7 done", "state %7 exit", "state %7 start", "state %7 exit"]);
  });

  it("names a prompt without a title by its kind", async () => {
    const { fire } = load();
    fire("ui_prompt_start", { reason: "ui_prompt", kind: "select" });
    await fire("session_shutdown", { reason: "quit" });
    expect(calls()[0]).toBe("state %7 prompt select");
  });

  it("goes back to idle after a prompt outside a run", async () => {
    const { fire } = load();
    fire("ui_prompt_start", { reason: "ui_prompt", kind: "input", title: "Name?" });
    fire("ui_prompt_end", { reason: "ui_prompt" });
    await fire("session_shutdown", { reason: "quit" });
    expect(calls().slice(0, 2)).toEqual(["state %7 prompt Name?", "state %7 idle"]);
  });

  it("does nothing outside tmux", async () => {
    delete process.env.TMUX_PANE;
    const { fire } = load();
    fire("session_start", { reason: "startup" });
    await fire("session_shutdown", { reason: "quit" });
    expect(calls()).toEqual([]);
  });

  it("does nothing in a subagent or print run, which shares the parent pane", async () => {
    for (const mode of ["json", "print"]) {
      const { fire } = load(mode);
      fire("session_start", { reason: "startup" });
      fire("agent_settled");
      await fire("session_shutdown", { reason: "quit" });
    }
    expect(calls()).toEqual([]);
  });

  it("/tag sets the task tag of this pane's window", async () => {
    const { run, notes } = load();
    await run("tag", "  openreplay ");
    expect(calls()).toEqual(["tag %7 openreplay"]);
    expect(notes).toEqual(["tmux tag: openreplay"]);
  });

  it("/tag with no name removes the tag", async () => {
    const { run, notes } = load();
    await run("tag", "");
    expect(calls()).toEqual(["tag %7"]);
    expect(notes).toEqual(["tmux tag removed"]);
  });

  it("/tag waits for the state calls before it, so the calls stay in order", async () => {
    const { fire, run } = load();
    fire("session_start", { reason: "startup" });
    await run("tag", "x");
    expect(calls()).toEqual(["state %7 start", "tag %7 x"]);
  });

  it("/tag outside tmux says so and calls nothing", async () => {
    delete process.env.TMUX_PANE;
    const { run, notes } = load();
    await run("tag", "x");
    expect(calls()).toEqual([]);
    expect(notes).toEqual(["not in tmux: no tag"]);
  });

  it("does not fail when the script is missing", async () => {
    process.env.PI_TMUX_BIN = join(dir, "missing.sh");
    const { fire } = load();
    fire("session_start", { reason: "startup" });
    await expect(fire("session_shutdown", { reason: "quit" })).resolves.not.toThrow();
  });
});
