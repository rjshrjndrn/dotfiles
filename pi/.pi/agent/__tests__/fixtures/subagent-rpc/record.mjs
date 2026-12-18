#!/usr/bin/env node
// Records real `pi --mode rpc` transcripts for the subagent tests.
// Each case writes <case>.jsonl: one {t, dir, rec} line for each stdin
// write ("in"), stdout record ("out"), stdin close ("eof") and exit ("exit").
// message_update and tool_execution_update records are counted, not kept.
//
//   node record.mjs [case ...]   (default: all cases; model: $MODEL or anthropic/claude-haiku-4-5)
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const MODEL = process.env.MODEL ?? "anthropic/claude-haiku-4-5";
const LIMIT_MS = 120_000;
const NOISE = new Set(["message_update", "tool_execution_update"]);

function session(name, extraArgs = []) {
  const cwd = mkdtempSync(join(tmpdir(), "subagent-rpc-"));
  const child = spawn("pi", ["--mode", "rpc", "--no-session", "--model", MODEL, "--tools", "bash", ...extraArgs], {
    cwd,
    stdio: ["pipe", "pipe", "pipe"],
  });
  const t0 = Date.now();
  const lines = [];
  const noise = {};
  const waiters = [];
  let buf = "";
  let stderr = "";
  const log = (dir, rec) => lines.push({ t: Date.now() - t0, dir, rec });
  const seen = [];

  child.stdout.on("data", (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      if (!line.trim()) continue;
      let rec;
      try {
        rec = JSON.parse(line);
      } catch {
        log("raw", line);
        continue;
      }
      if (NOISE.has(rec.type)) {
        noise[rec.type] = (noise[rec.type] ?? 0) + 1;
        continue;
      }
      log("out", rec);
      seen.push(rec);
      for (const w of [...waiters]) if (w.test(rec)) { waiters.splice(waiters.indexOf(w), 1); w.done(rec); }
    }
  });
  child.stderr.on("data", (d) => (stderr += d));
  child.stdin.on("error", (e) => log("stdin_error", String(e)));

  const exited = new Promise((res) => child.on("close", (code, signal) => {
    log("exit", { code, signal });
    res({ code, signal });
  }));

  return {
    send(rec) {
      log("in", rec);
      child.stdin.write(`${JSON.stringify(rec)}\n`);
    },
    eof() {
      log("eof", null);
      child.stdin.end();
    },
    /** The n-th record (1-based, counted from the start) that matches test. */
    wait(test, n = 1) {
      return new Promise((res, rej) => {
        let count = seen.filter(test).length;
        if (count >= n) return res(seen.filter(test)[n - 1]);
        const w = { test: (r) => test(r) && ++count >= n, done: res };
        waiters.push(w);
        setTimeout(() => rej(new Error(`${name}: timeout waiting`)), LIMIT_MS);
      });
    },
    async finish() {
      const timer = setTimeout(() => child.kill("SIGKILL"), LIMIT_MS);
      const exit = await exited;
      clearTimeout(timer);
      log("noise", noise);
      if (stderr.trim()) log("stderr", stderr.slice(-4000));
      writeFileSync(join(here, `${name}.jsonl`), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
      return exit;
    },
  };
}

const is = (type) => (r) => r.type === type;
const resp = (id) => (r) => r.type === "response" && r.id === id;

const cases = {
  // A1: one task, then close stdin after the settle.
  async a1_task() {
    const s = session("a1_task");
    s.send({ id: "0", type: "prompt", message: "[send 0] Reply with exactly: ONE" });
    await s.wait(is("agent_settled"));
    s.eof();
    return s.finish();
  },
  // A2: a steer while a tool runs.
  async a2_steer_running() {
    const s = session("a2_steer_running");
    s.send({ id: "0", type: "prompt", message: "[send 0] Run the bash command `sleep 4; echo done`, then reply with the word FIRST." });
    await s.wait(is("tool_execution_start"));
    s.send({ id: "1", type: "prompt", streamingBehavior: "steer", message: "[send 1] Also reply with the word SECOND." });
    await s.wait(is("agent_settled"));
    s.eof();
    return s.finish();
  },
  // A3: a send as soon as the parent reads agent_settled.
  async a3_send_at_settle() {
    const s = session("a3_send_at_settle");
    s.send({ id: "0", type: "prompt", message: "[send 0] Reply with exactly: ONE" });
    await s.wait(is("agent_settled"));
    s.send({ id: "1", type: "prompt", streamingBehavior: "steer", message: "[send 1] Reply with exactly: TWO" });
    await s.wait(is("agent_settled"), 2);
    s.eof();
    return s.finish();
  },
  // A4: stdin EOF while a tool runs.
  async a4_eof_running() {
    const s = session("a4_eof_running");
    s.send({ id: "0", type: "prompt", message: "[send 0] Run the bash command `sleep 5; echo done`, then reply with the word DONE." });
    await s.wait(is("tool_execution_start"));
    s.eof();
    return s.finish();
  },
  // A5: a bare steer to an idle child (no prompt runs).
  async a5_bare_steer_idle() {
    const s = session("a5_bare_steer_idle");
    s.send({ id: "0", type: "steer", message: "[send 0] Reply with exactly: ONE" });
    await s.wait(resp("0"));
    await new Promise((r) => setTimeout(r, 3000));
    s.eof();
    return s.finish();
  },
  // A6: get_state when idle, during a tool, in the agent_settled emit
  // (a test extension holds it for 2 s), and after agent_settled.
  async a6_get_state() {
    const s = session("a6_get_state", ["-e", join(here, "slow-settle.ts")]);
    s.send({ id: "g0", type: "get_state" });
    await s.wait(resp("g0"));
    s.send({ id: "0", type: "prompt", message: "[send 0] Run the bash command `sleep 3; echo done`, then reply with the word DONE." });
    await s.wait(is("tool_execution_start"));
    s.send({ id: "g1", type: "get_state" });
    await s.wait(resp("g1"));
    await s.wait(is("agent_end"));
    s.send({ id: "g2", type: "get_state" });
    await s.wait(resp("g2"));
    await s.wait(is("agent_settled"));
    s.send({ id: "g3", type: "get_state" });
    await s.wait(resp("g3"));
    s.eof();
    return s.finish();
  },
};

const names = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(cases);
for (const n of names) {
  const t = Date.now();
  try {
    const exit = await cases[n]();
    console.log(`${n}: exit ${JSON.stringify(exit)} in ${Date.now() - t} ms`);
  } catch (e) {
    console.log(`${n}: ERROR ${e.message}`);
    process.exitCode = 1;
  }
}
