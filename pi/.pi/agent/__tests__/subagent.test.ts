import { describe, it, expect } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import { buildArgs, parseOutput, formatResult, formatEntry, toText, Runner, waitOrDetach, foldCall } from "../subagent-lib/run.ts";

/**
 * Subagent Behavior
 *
 * The main agent hands a task to a child `pi --mode rpc --no-session`.
 * The task goes in on stdin (see subagent-rpc.test.ts).
 * The child is ephemeral: no session file, no agent roles. The main agent
 * writes the full instruction and picks model, tools and cwd.
 *
 * Rules:
 * - model left out = parent's model + thinking level
 * - tools left out = pi's default tools (no --tools flag)
 * - result = last assistant text + one cost line
 * - non-zero exit or error stop = error, with stderr
 * - shutdown() stops every running child: SIGTERM, then SIGKILL after a grace time
 * - abort (Esc) during wait does NOT kill: the child moves to background
 */

const node = process.execPath;
const ev = (text: string, cost = 0.1, stopReason = "stop", errorMessage?: string) =>
  JSON.stringify({
    type: "message_end",
    message: {
      role: "assistant",
      model: "claude-fable-5-2",
      content: text ? [{ type: "text", text }] : [],
      usage: { input: 1000, output: 200, cost: { total: cost } },
      stopReason,
      errorMessage,
    },
  });

describe("buildArgs", () => {
  it("uses the given model, tools and task", () => {
    expect(
      buildArgs({ task: "review X", model: "anthropic/claude-fable-5-2", tools: "read,grep" }, {}),
    ).toEqual([
      "--mode", "rpc", "--no-session",
      "--model", "anthropic/claude-fable-5-2",
      "--tools", "read,grep,tool_search",
    ]);
  });

  // Deferred tools, skills and MCP tools are reachable only through tool_search.
  it("adds tool_search to a plain allowlist one time", () => {
    expect(buildArgs({ task: "t", tools: "read,tool_search" }, {})).toContain("read,tool_search");
  });

  it("does not change a +/- list, which keeps the default tools", () => {
    expect(buildArgs({ task: "t", tools: "+grep,-write" }, {})).toContain("+grep,-write");
  });

  it("falls back to parent model and thinking level", () => {
    expect(buildArgs({ task: "t" }, { model: "anthropic/opus", thinking: "high" })).toEqual([
      "--mode", "rpc", "--no-session",
      "--model", "anthropic/opus",
      "--thinking", "high",
    ]);
  });

  it("does not add parent thinking when model is given", () => {
    expect(buildArgs({ task: "t", model: "m" }, { model: "p", thinking: "high" })).not.toContain("--thinking");
  });

  it("keeps the task out of argv: it goes on stdin, so '-' or '@' is not parsed as a flag or file", () => {
    expect(buildArgs({ task: "- [ ] fix" }, {}).join(" ")).not.toContain("fix");
    expect(buildArgs({ task: "@src/a.ts review" }, {}).join(" ")).not.toContain("@src");
  });

  it("a named session resumes its file instead of --no-session", () => {
    expect(buildArgs({ task: "t", sessionFile: "/s/abc/review.jsonl" }, {})).toEqual([
      "--mode", "rpc", "--session", "/s/abc/review.jsonl",
    ]);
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
    expect(r.usage).toEqual({ input: 2000, cacheRead: 0, cacheWrite: 0, output: 400, cost: 0.30000000000000004, turns: 2 });
  });

  it("sums cache read and cache write over turns", () => {
    const turn = (cacheRead: number, cacheWrite: number) =>
      JSON.stringify({ type: "message_end", message: { role: "assistant", content: [], usage: { input: 1, cacheRead, cacheWrite, output: 5, cost: { total: 0 } } } });
    const r = parseOutput([turn(0, 4000), turn(4000, 300)].join("\n"));
    expect(r.usage).toMatchObject({ input: 2, cacheRead: 4000, cacheWrite: 4300 });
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

  /** A resumed child sends most of its input from the cache: the line must show it, or reuse cannot be judged. */
  it("counts cache tokens as input and shows the split", () => {
    const r = parseOutput(
      JSON.stringify({
        type: "message_end",
        message: { role: "assistant", model: "claude-fable-5-2", content: [{ type: "text", text: "ok" }], usage: { input: 2, cacheRead: 50000, cacheWrite: 4000, output: 200, cost: { total: 0.41 } } },
      }),
    );
    expect(formatResult("sub-3", r)).toBe("ok\n\n[sub-3: claude-fable-5-2, 54002 in (50000 cache read, 4000 cache write) / 200 out, $0.41]");
  });
});

describe("toText", () => {
  const exit = ({ stdout = "", ...o }: Partial<{ exitCode: number | null; signal: string | null; stdout: string; stderr: string; killed: boolean }>) => ({
    exitCode: 0, signal: null, stderr: "", killed: false, parsed: parseOutput(stdout), ...o,
  });
  const COST = "[sub-1: claude-fable-5-2, 1000 in / 200 out, $0.41]";

  it("returns text and cost line on success", () => {
    expect(toText("sub-1", exit({ stdout: ev("ok", 0.41) }))).toEqual({ text: `ok\n\n${COST}`, isError: false });
  });

  it("names the signal when a child is killed from outside with no stderr", () => {
    const r = toText("sub-1", exit({ exitCode: null, signal: "SIGKILL" }));
    expect(r).toEqual({ text: "[sub-1] failed (exit null): terminated by SIGKILL", isError: true });
  });

  it("says 'no output' when there is nothing else to report", () => {
    expect(toText("sub-1", exit({ exitCode: 1 })).text).toBe("[sub-1] failed (exit 1): no output");
  });

  it("uses the tail of stderr", () => {
    expect(toText("sub-1", exit({ exitCode: 1, stderr: "  Unknown option  \n" })).text).toBe("[sub-1] failed (exit 1): Unknown option");
  });

  it("prefers the model error message and keeps the cost line", () => {
    const r = toText("sub-1", exit({ stdout: ev("", 0.41, "error", "rate limited"), stderr: "noise" }));
    expect(r).toEqual({ text: `[sub-1] failed (exit 0): rate limited\n\n${COST}`, isError: true });
  });

  it("treats an aborted stop as an error even with exit 0", () => {
    const r = toText("sub-1", exit({ stdout: ev("half", 0.41, "aborted") }));
    expect(r).toEqual({ text: `[sub-1] failed (exit 0): aborted\n\n${COST}`, isError: true });
  });

  it("treats exit 0 with no assistant text as an error", () => {
    expect(toText("sub-1", exit({})).isError).toBe(true);
  });

  it("adds a note when the answer hit the output limit", () => {
    const r = toText("sub-1", exit({ stdout: ev("cut", 0.41, "length") }));
    expect(r).toEqual({ text: `cut\n\n[answer cut at the output token limit]\n${COST}`, isError: false });
  });

  it("cuts long text by bytes and keeps the cost line", () => {
    const r = toText("sub-1", exit({ stdout: ev("─".repeat(60_000), 0.41) }));
    const [body] = r.text.split("\n\n[truncated");
    expect(Buffer.byteLength(body)).toBeLessThanOrEqual(50_000);
    expect(body).not.toContain("\uFFFD");
    expect(r.text).toContain("[truncated: 180000 bytes, showing first 50000]");
    expect(r.text.endsWith(COST)).toBe(true);
  });

  it("keeps the cost line when killed", () => {
    expect(toText("sub-1", exit({ killed: true, exitCode: null, signal: "SIGTERM", stdout: ev("x", 0.41) })).text).toBe(
      `[sub-1] killed\n\n${COST}`,
    );
  });
});

describe("Runner", () => {
  it("busy(file) names the running child on a session file, until the child closes", async () => {
    const runner = new Runner();
    const { id, done } = runner.start({
      command: node, args: ["-e", "setTimeout(()=>{},150)"], cwd: process.cwd(),
      meta: { task: "t", session: "review", sessionFile: "/s/review.jsonl" },
    });
    expect(runner.busy("/s/review.jsonl")).toBe(id);
    expect(runner.busy("/s/other.jsonl")).toBeUndefined();
    expect(runner.get(id)?.session).toBe("review");
    await done;
    expect(runner.busy("/s/review.jsonl")).toBeUndefined();
  });

  it("resolves with the child's output", async () => {
    const runner = new Runner();
    const script = `console.log(${JSON.stringify(ev("done"))})`;
    const { id, done } = runner.start({ command: node, args: ["-e", script], cwd: process.cwd() });
    expect(id).toMatch(/^sub-1-[0-9a-z]+-[0-9a-f]{4}$/);
    const r = await done;
    expect(r.exitCode).toBe(0);
    expect(r.parsed.text).toBe("done");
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

  it("reports the signal when the child dies from one", async () => {
    const r = await new Runner().start({ command: node, args: ["-e", "process.kill(process.pid, 'SIGKILL')"], cwd: "/tmp" }).done;
    expect(r.exitCode).toBeNull();
    expect(r.signal).toBe("SIGKILL");
  });

  it("runs in the given cwd", async () => {
    const r = await new Runner().start({ command: node, args: ["-e", `console.log(JSON.stringify({type:"message_end",message:{role:"assistant",content:[{type:"text",text:process.cwd()}],usage:{}}}))`], cwd: "/tmp" }).done;
    expect(r.parsed.text).toBe("/tmp");
  });

  it("parses multibyte text split across chunks and a last line with no newline", async () => {
    const big = "─".repeat(200_000);
    const evSrc = `(t) => JSON.stringify({type:"message_end",message:{role:"assistant",content:[{type:"text",text:t}],usage:{}}})`;
    const script = `const ev = ${evSrc}; process.stdout.write(ev("first") + "\\n" + ev("\\u2500".repeat(200000)))`;
    const r = await new Runner().start({ command: node, args: ["-e", script], cwd: "/tmp" }).done;
    expect(r.parsed.usage.turns).toBe(2);
    expect(r.parsed.text).toBe(big);
  });

  it("reports a missing cwd clearly", async () => {
    const r = await new Runner().start({ command: node, args: ["-e", ""], cwd: "/no/such/dir" }).done;
    expect(r.exitCode).toBeNull();
    expect(r.stderr).toBe("cwd does not exist: /no/such/dir");
  });

  it("marks the child with PI_SUBAGENT=1 so it does not load subagent tools", async () => {
    const r = await new Runner().start({ command: node, args: ["-e", "process.stderr.write(String(process.env.PI_SUBAGENT))"], cwd: "/tmp" }).done;
    expect(r.stderr).toBe("1");
  });

  it("keeps only the tail of stderr", async () => {
    const r = await new Runner().start({ command: node, args: ["-e", "process.stderr.write('a'.repeat(100000) + 'END')"], cwd: "/tmp" }).done;
    expect(r.stderr.length).toBeLessThanOrEqual(4000);
    expect(r.stderr.endsWith("END")).toBe(true);
  });

  it("shutdown stops running children", async () => {
    const runner = new Runner();
    const { done } = runner.start({ command: node, args: ["-e", "setTimeout(()=>{},60000)"], cwd: process.cwd() });
    expect(runner.running()).toBe(1);
    await runner.shutdown();
    const r = await done;
    expect(r.killed).toBe(true);
    expect(runner.running()).toBe(0);
  });

});

// The child writes this file once its SIGTERM handler is set, so a slow node start cannot race the test.
let readyN = 0;
const readyFile = () => `${os.tmpdir()}/subagent-ready-${process.pid}-${++readyN}`;
const ready = (f: string) => `require('fs').writeFileSync(${JSON.stringify(f)}, '')`;
const waitFor = async (f: string) => {
  for (let i = 0; i < 200 && !fs.existsSync(f); i++) await new Promise((r) => setTimeout(r, 25));
  fs.rmSync(f, { force: true });
};

describe("Runner log file", () => {
  const dir = () => fs.mkdtempSync(`${os.tmpdir()}/subagent-log-`);
  const lines = (f: string) => fs.readFileSync(f, "utf8").trim().split("\n").map((l) => JSON.parse(l));

  it("ids are unique across runners started in the same ms", () => {
    const a = new Runner({ logDir: dir() }).start({ command: node, args: ["-e", ""], cwd: "/tmp" }).id;
    const b = new Runner({ logDir: dir() }).start({ command: node, args: ["-e", ""], cwd: "/tmp" }).id;
    expect(a).not.toBe(b);
  });

  it("writes JSON events to <logDir>/<id>.jsonl without events that repeat other lines", async () => {
    const d = dir();
    const runner = new Runner({ logDir: d });
    const upd = JSON.stringify({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "x" } });
    const tool = JSON.stringify({ type: "tool_execution_start", toolName: "bash", args: { command: "ls" } });
    const dup = ["message_start", "tool_execution_update", "turn_end", "agent_end"].map((type) => JSON.stringify({ type }));
    const script = `console.log(${JSON.stringify([tool, upd, ...dup, ev("done")].join("\n"))})`;
    const { id, done } = runner.start({ command: node, args: ["-e", script], cwd: "/tmp" });
    await done;
    const f = `${d}/${id}.jsonl`;
    expect(runner.get(id)?.log).toBe(f);
    expect(lines(f).map((l) => l.type)).toEqual(["tool_execution_start", "message_end"]);
  });

  it("wraps stderr as JSON lines in the same file", async () => {
    const d = dir();
    const { id, done } = new Runner({ logDir: d }).start({ command: node, args: ["-e", "process.stderr.write('boom')"], cwd: "/tmp" });
    await done;
    expect(lines(`${d}/${id}.jsonl`)).toEqual([{ type: "stderr", text: "boom" }]);
  });
});

describe("Runner shutdown", () => {
  it("waits for children to close after SIGTERM", async () => {
    const runner = new Runner();
    const f = readyFile();
    runner.start({ command: node, args: ["-e", `process.on('SIGTERM',()=>setTimeout(()=>process.exit(0),200)); ${ready(f)}; setTimeout(()=>{},60000)`], cwd: "/tmp" });
    await waitFor(f);
    const t = Date.now();
    await runner.shutdown(2000);
    expect(runner.running()).toBe(0);
    expect(Date.now() - t).toBeGreaterThanOrEqual(150);
  });

  it("SIGKILLs a child that ignores SIGTERM after the grace time", async () => {
    const runner = new Runner();
    const f = readyFile();
    const { done } = runner.start({ command: node, args: ["-e", `process.on('SIGTERM',()=>{}); ${ready(f)}; setTimeout(()=>{},60000)`], cwd: "/tmp" });
    await waitFor(f);
    const t = Date.now();
    await runner.shutdown(300);
    expect((await done).signal).toBe("SIGKILL");
    expect(Date.now() - t).toBeLessThan(1500);
  });

  it("returns at once when nothing runs", async () => {
    const t = Date.now();
    await new Runner().shutdown(2000);
    expect(Date.now() - t).toBeLessThan(50);
  });
});

describe("Runner list / get / kill", () => {
  it("lists children with meta and state", async () => {
    const runner = new Runner();
    const a = runner.start({ command: node, args: ["-e", "setTimeout(()=>{},300)"], cwd: "/tmp", meta: { model: "anthropic/claude-fable-5-2", task: "review" } });
    const list = runner.list();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: a.id, model: "anthropic/claude-fable-5-2", task: "review", cwd: "/tmp", state: "running" });
    await a.done;
  });

  it("marks done with exit code and cost, failed on non-zero exit", async () => {
    const runner = new Runner();
    const ok = runner.start({ command: node, args: ["-e", `console.log(${JSON.stringify(ev("x", 0.41))})`], cwd: "/tmp" });
    const bad = runner.start({ command: node, args: ["-e", "process.exit(2)"], cwd: "/tmp" });
    await Promise.all([ok.done, bad.done]);
    expect(runner.get(ok.id)).toMatchObject({ state: "done", exitCode: 0, cost: 0.41 });
    expect(runner.get(bad.id)).toMatchObject({ state: "failed", exitCode: 2 });
  });

  it("kill(id) stops one running child and marks it killed", async () => {
    const runner = new Runner();
    const a = runner.start({ command: node, args: ["-e", "setTimeout(()=>{},60000)"], cwd: "/tmp" });
    const b = runner.start({ command: node, args: ["-e", "setTimeout(()=>{},300)"], cwd: "/tmp" });
    expect(runner.kill(a.id)).toBe(true);
    expect((await a.done).killed).toBe(true);
    expect(runner.get(a.id)?.state).toBe("killed");
    expect((await b.done).killed).toBe(false);
  });

  it("kill(id) returns false for unknown or finished children", async () => {
    const runner = new Runner();
    const a = runner.start({ command: node, args: ["-e", ""], cwd: "/tmp" });
    await a.done;
    expect(runner.kill(a.id)).toBe(false);
    expect(runner.kill("sub-99")).toBe(false);
    expect(runner.get("sub-99")).toBeUndefined();
  });
});

describe("formatEntry", () => {
  const base = { id: "sub-2", model: "anthropic/claude-fable-5-2", cwd: "/tmp", startedAt: 0 };
  it("shows running child with age and short task", () => {
    const task = "You are a senior reviewer.\nReview " + "x".repeat(100);
    const s = formatEntry({ ...base, task, state: "running" }, 192_000);
    expect(s).toBe(`sub-2 running 3m12s claude-fable-5-2 "You are a senior reviewer. Review ${"x".repeat(46)}…"`);
  });
  it("shows exit code and cost for finished child", () => {
    const s = formatEntry({ ...base, task: "t", state: "done", exitCode: 0, cost: 0.41, endedAt: 5_000 }, 999_000);
    expect(s).toBe('sub-2 done 5s claude-fable-5-2 "t" exit 0 $0.41');
  });
  it("shows the log path when there is one", () => {
    expect(formatEntry({ ...base, task: "t", state: "running", log: "/tmp/x.jsonl" }, 0)).toBe(
      'sub-2 running 0s claude-fable-5-2 "t" log /tmp/x.jsonl',
    );
  });
  it("shows default when model is unknown", () => {
    expect(formatEntry({ ...base, model: undefined, task: "t", state: "running" }, 0)).toBe('sub-2 running 0s default "t"');
  });
});

describe("Runner onChange", () => {
  it("fires on start and on exit", async () => {
    const runner = new Runner();
    const seen: number[] = [];
    runner.onChange = () => seen.push(runner.running());
    const { done } = runner.start({ command: node, args: ["-e", ""], cwd: "/tmp" });
    await done;
    expect(seen).toEqual([1, 0]);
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

/**
 * Calls of each child, for the tree above the input bar: the last 3 calls
 * (a call that still runs stays before a finished one) and a total count.
 */
describe("foldCall", () => {
  const start = (id: string, args: object = { i: "read the config", path: "/a" }, toolName = "read") =>
    ({ type: "tool_execution_start", toolCallId: id, toolName, args });
  const end = (id: string, o: object = {}) => ({ type: "tool_execution_end", toolCallId: id, isError: false, durationMs: 8, ...o });
  const fresh = () => ({ calls: [] as any[], callCount: 0 });

  it("start adds a pending call with the intent as label, else the first string arg", () => {
    const e = fresh();
    expect(foldCall(e, start("a"), 1000)).toBe(true);
    expect(foldCall(e, start("b", { command: "ls -la", timeout: 5 }, "bash"), 1001)).toBe(true);
    expect(e.calls).toEqual([
      { id: "a", tool: "read", label: "read the config", time: 1000, status: "pending" },
      { id: "b", tool: "bash", label: "ls -la", time: 1001, status: "pending" },
    ]);
    expect(e.callCount).toBe(2);
  });

  it("end sets ok and the duration; without durationMs it uses now - start", () => {
    const e = fresh();
    foldCall(e, start("a"), 1000);
    foldCall(e, start("b"), 1000);
    expect(foldCall(e, end("b", { durationMs: undefined }), 1500)).toBe(true);
    expect(foldCall(e, end("a"), 1600)).toBe(true);
    expect(e.calls.map((c) => [c.id, c.status, c.durationMs])).toEqual([["a", "ok", 8], ["b", "ok", 500]]);
  });

  it("an error end keeps a short error text", () => {
    const e = fresh();
    foldCall(e, start("a", { command: "cfg" }, "bash"), 0);
    const result = { content: [{ type: "text", text: "cfg: not found\n\nCommand exited with code 127" }] };
    foldCall(e, end("a", { isError: true, result }), 5);
    expect(e.calls[0]).toMatchObject({ status: "error", error: "[exit code 127]" });
  });

  it("ignores unknown ids, other events and events without an id", () => {
    const e = fresh();
    expect(foldCall(e, end("zz"), 0)).toBe(false);
    expect(foldCall(e, { type: "message_end" }, 0)).toBe(false);
    expect(foldCall(e, { type: "tool_execution_start", toolName: "bash" }, 0)).toBe(false);
    expect(foldCall(e, undefined, 0)).toBe(false);
    expect(e).toEqual(fresh());
  });

  it("keeps 3 calls: the oldest finished call goes first, a running call stays", () => {
    const e = fresh();
    foldCall(e, start("slow"), 0);
    for (const id of ["b", "c", "d"]) {
      foldCall(e, start(id), 1);
      foldCall(e, end(id), 2);
    }
    expect(e.calls.map((c) => c.id)).toEqual(["slow", "c", "d"]);
    expect(e.callCount).toBe(4);
  });

  it("with 4 running calls, the oldest goes", () => {
    const e = fresh();
    for (const id of ["a", "b", "c", "d"]) foldCall(e, start(id), 0);
    expect(e.calls.map((c) => c.id)).toEqual(["b", "c", "d"]);
  });
});

describe("Runner calls", () => {
  const line = (o: object) => JSON.stringify(o);
  it("shows calls in onChange while the child runs, and clears them when it ends", async () => {
    const runner = new Runner();
    const seen: string[][] = [];
    runner.onChange = () => seen.push(runner.list()[0].calls.map((c) => `${c.id}:${c.status}`));
    const script = [
      `console.log(${JSON.stringify(line({ type: "tool_execution_start", toolCallId: "a", toolName: "bash", args: { i: "count" } }))})`,
      `console.log(${JSON.stringify(line({ type: "tool_execution_update", toolCallId: "a" }))})`,
      `setTimeout(() => console.log(${JSON.stringify(line({ type: "tool_execution_end", toolCallId: "a", isError: false, durationMs: 3 }))}), 100)`,
      `setTimeout(() => {}, 200)`,
    ].join(";");
    const { done } = runner.start({ command: node, args: ["-e", script], cwd: "/tmp" });
    await done;
    expect(seen).toEqual([[], ["a:pending"], ["a:ok"], []]);
    expect(runner.list()[0].callCount).toBe(1);
  });
});
