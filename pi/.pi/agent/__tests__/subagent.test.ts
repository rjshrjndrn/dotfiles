import { describe, it, expect } from "vitest";
import { buildArgs, parseOutput, formatResult, Runner, waitOrDetach } from "../subagent-lib/run.ts";

/**
 * Subagent Behavior
 *
 * The main agent hands a task to a child `pi --mode json -p --no-session`.
 * The child is ephemeral: no session file, no agent roles. The main agent
 * writes the full instruction and picks model, tools and cwd.
 *
 * Rules:
 * - model left out = parent's model + thinking level
 * - tools left out = pi's default tools (no --tools flag)
 * - result = last assistant text + one cost line
 * - non-zero exit or error stop = error, with stderr
 * - killAll() stops every running child (session shutdown): SIGTERM, then SIGKILL
 * - abort (Esc) during wait does NOT kill: the child moves to background
 */

const node = process.execPath;
const ev = (text: string, cost = 0.1) =>
  JSON.stringify({
    type: "message_end",
    message: {
      role: "assistant",
      model: "claude-fable-5-2",
      content: [{ type: "text", text }],
      usage: { input: 1000, output: 200, cost: { total: cost } },
      stopReason: "stop",
    },
  });

describe("buildArgs", () => {
  it("uses the given model, tools and task", () => {
    expect(
      buildArgs({ task: "review X", model: "anthropic/claude-fable-5-2", tools: "read,grep" }, {}),
    ).toEqual([
      "--mode", "json", "-p", "--no-session",
      "--model", "anthropic/claude-fable-5-2",
      "--tools", "read,grep",
      "review X",
    ]);
  });

  it("falls back to parent model and thinking level", () => {
    expect(buildArgs({ task: "t" }, { model: "anthropic/opus", thinking: "high" })).toEqual([
      "--mode", "json", "-p", "--no-session",
      "--model", "anthropic/opus",
      "--thinking", "high",
      "t",
    ]);
  });

  it("does not add parent thinking when model is given", () => {
    expect(buildArgs({ task: "t", model: "m" }, { model: "p", thinking: "high" })).not.toContain("--thinking");
  });

  it("omits --tools when tools are left out", () => {
    expect(buildArgs({ task: "t" }, {})).not.toContain("--tools");
  });
});

describe("parseOutput", () => {
  it("takes the last assistant text and sums usage", () => {
    const out = [ev("first", 0.1), "not json", ev("final", 0.2), ""].join("\n");
    const r = parseOutput(out);
    expect(r.text).toBe("final");
    expect(r.model).toBe("claude-fable-5-2");
    expect(r.usage).toEqual({ input: 2000, output: 400, cost: 0.30000000000000004, turns: 2 });
  });

  it("reports an error stop", () => {
    const bad = JSON.stringify({
      type: "message_end",
      message: { role: "assistant", content: [], usage: { input: 0, output: 0, cost: { total: 0 } }, stopReason: "error", errorMessage: "rate limited" },
    });
    expect(parseOutput(bad).error).toBe("rate limited");
  });
});

describe("formatResult", () => {
  it("appends one cost line", () => {
    const r = parseOutput(ev("looks good", 0.41));
    expect(formatResult("sub-3", r)).toBe("looks good\n\n[sub-3: claude-fable-5-2, 1000 in / 200 out, $0.41]");
  });
});

describe("Runner", () => {
  it("resolves with the child's output", async () => {
    const runner = new Runner();
    const script = `console.log(${JSON.stringify(ev("done"))})`;
    const { id, done } = runner.start({ command: node, args: ["-e", script], cwd: process.cwd() });
    expect(id).toMatch(/^sub-\d+$/);
    const r = await done;
    expect(r.exitCode).toBe(0);
    expect(parseOutput(r.stdout).text).toBe("done");
  });

  it("returns before the child exits", async () => {
    const runner = new Runner();
    let settled = false;
    const { done } = runner.start({ command: node, args: ["-e", "setTimeout(()=>{},300)"], cwd: process.cwd() });
    done.then(() => (settled = true));
    await new Promise((r) => setTimeout(r, 50));
    expect(settled).toBe(false);
    await done;
    expect(settled).toBe(true);
  });

  it("captures stderr and exit code on failure", async () => {
    const r = await new Runner().start({
      command: node,
      args: ["-e", "console.error('boom'); process.exit(3)"],
      cwd: process.cwd(),
    }).done;
    expect(r.exitCode).toBe(3);
    expect(r.stderr).toContain("boom");
  });

  it("runs in the given cwd", async () => {
    const r = await new Runner().start({ command: node, args: ["-e", "console.log(process.cwd())"], cwd: "/tmp" }).done;
    expect(r.stdout.trim()).toBe("/tmp");
  });

  it("killAll stops running children", async () => {
    const runner = new Runner();
    const { done } = runner.start({ command: node, args: ["-e", "setTimeout(()=>{},60000)"], cwd: process.cwd() });
    expect(runner.running()).toBe(1);
    runner.killAll();
    const r = await done;
    expect(r.killed).toBe(true);
    expect(runner.running()).toBe(0);
  });

  it("killAll uses SIGKILL if SIGTERM is ignored", async () => {
    const runner = new Runner({ killGraceMs: 100 });
    const { done } = runner.start({
      command: node,
      args: ["-e", "process.on('SIGTERM',()=>{}); setTimeout(()=>{},60000)"],
      cwd: process.cwd(),
    });
    await new Promise((r) => setTimeout(r, 100));
    runner.killAll();
    const r = await done;
    expect(r.killed).toBe(true);
  });
});

describe("waitOrDetach", () => {
  it("returns the exit when the child ends first", async () => {
    const { done } = new Runner().start({ command: node, args: ["-e", ""], cwd: process.cwd() });
    const r = await waitOrDetach(done, new AbortController().signal);
    expect(r).not.toBe("detached");
  });

  it("returns 'detached' on abort and leaves the child running", async () => {
    const runner = new Runner();
    const ac = new AbortController();
    const { done } = runner.start({ command: node, args: ["-e", "setTimeout(()=>{},300)"], cwd: process.cwd() });
    setTimeout(() => ac.abort(), 50);
    expect(await waitOrDetach(done, ac.signal)).toBe("detached");
    expect(runner.running()).toBe(1);
    const r = await done;
    expect(r.killed).toBe(false);
    expect(r.exitCode).toBe(0);
  });

  it("returns 'detached' at once if already aborted", async () => {
    const ac = new AbortController();
    ac.abort();
    const runner = new Runner();
    const { done } = runner.start({ command: node, args: ["-e", "setTimeout(()=>{},200)"], cwd: process.cwd() });
    expect(await waitOrDetach(done, ac.signal)).toBe("detached");
    await done;
  });
});
