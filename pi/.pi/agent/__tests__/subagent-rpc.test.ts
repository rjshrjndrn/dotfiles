import { describe, it, expect } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import { RpcReader, type Out } from "../subagent-lib/rpc-reader.ts";
import { Runner, toText, ctlSend, parseOutput, type Exit } from "../subagent-lib/run.ts";

/**
 * Subagent RPC reader (parent side of `pi --mode rpc`)
 *
 * The parent writes prompts to the child stdin and reads records from its
 * stdout. stdin EOF aborts a run in the child (transcript a4), so the reader
 * must close stdin only when the child is idle.
 * Model: subagent-lib/model/SubagentSend.tla (variant "design").
 *
 * Rules:
 * - each send (the task is send 0) is prompt{streamingBehavior:"steer"}
 *   with the message "[send N] <text>"
 * - a send is "due" from the write until its prompt response
 * - probe = get_state. Send it only when no send is due, no probe waits,
 *   and stdin is open. Triggers: agent_settled, a handled or failed
 *   response, or tick()
 * - answer isStreaming=false and no send due: mark each queued or started
 *   send that is not in the last queue_update "done", then close stdin
 * - at the exit, only "done" and "handled" sends are "ok"
 * - a send after the close is refused
 */

const writes = (out: Out[]) => out.flatMap((o) => ("write" in o ? [o.write] : []));
const closes = (out: Out[]) => out.some((o) => "close" in o);
const probeIn = (out: Out[]) => writes(out).find((w) => w.type === "get_state");

const started = (id: string) => ({ id, type: "response", command: "prompt", success: true, data: { disposition: "started" } });
const queued = (id: string) => ({ id, type: "response", command: "prompt", success: true, data: { disposition: "queued" } });
const handled = (id: string) => ({ id, type: "response", command: "prompt", success: true, data: { disposition: "handled" } });
const failed = (id: string, error: string) => ({ id, type: "response", command: "prompt", success: false, error });
const queue = (...steering: string[]) => ({ type: "queue_update", steering, followUp: [] });
const settled = { type: "agent_settled", aborted: false };
const state = (probe: Record<string, unknown>, isStreaming: boolean) => ({
  id: probe.id,
  type: "response",
  command: "get_state",
  success: true,
  data: { isStreaming, pendingMessageCount: 0 },
});

/** Answer the probe in `out` (it must exist). */
function answer(r: RpcReader, out: Out[], streaming: boolean): Out[] {
  const p = probeIn(out);
  expect(p, "a probe was expected").toBeDefined();
  return r.record(state(p!, streaming));
}

/** Task is running: send 0 written and started. */
function runningTask(): RpcReader {
  const r = new RpcReader("the task");
  r.start();
  r.record(started("0"));
  return r;
}

describe("Send format", () => {
  it("start writes the task as send 0: a steer prompt with a [send 0] prefix", () => {
    const r = new RpcReader("review the diff");
    expect(writes(r.start())).toEqual([
      { id: "0", type: "prompt", message: "[send 0] review the diff", streamingBehavior: "steer" },
    ]);
  });

  it("each send gets the next number and its own prefix", () => {
    const r = runningTask();
    const s1 = r.send("first");
    const s2 = r.send("second");
    expect(s1).toMatchObject({ n: 1 });
    expect(s2).toMatchObject({ n: 2 });
    expect(writes((s1 as any).out)).toEqual([
      { id: "1", type: "prompt", message: "[send 1] first", streamingBehavior: "steer" },
    ]);
    expect(writes((s2 as any).out)[0]).toMatchObject({ id: "2", message: "[send 2] second" });
  });

  it("a leading / does not start a command (R5): the prefix comes first", () => {
    const r = new RpcReader("/reload");
    expect(writes(r.start())[0].message).toBe("[send 0] /reload");
  });
});

describe("Probe rules", () => {
  it("agent_settled with no send due sends one get_state", () => {
    const r = runningTask();
    const p = probeIn(r.record(settled));
    expect(p).toMatchObject({ type: "get_state" });
    expect(typeof p!.id).toBe("string");
  });

  it("no probe while a send waits for its response", () => {
    const r = runningTask();
    r.send("more");
    expect(probeIn(r.record(settled))).toBeUndefined();
    expect(probeIn(r.tick())).toBeUndefined();
  });

  it("only one probe at a time", () => {
    const r = runningTask();
    expect(probeIn(r.record(settled))).toBeDefined();
    expect(probeIn(r.tick())).toBeUndefined();
    expect(probeIn(r.record(settled))).toBeUndefined();
  });

  it("a started or queued response is no trigger: the run settles later", () => {
    const r = new RpcReader("t");
    r.start();
    expect(probeIn(r.record(started("0")))).toBeUndefined();
    r.send("x");
    expect(probeIn(r.record(queued("1")))).toBeUndefined();
  });

  it("handled and failed responses are triggers (no agent_settled follows them)", () => {
    const a = runningTask();
    a.send("x");
    expect(probeIn(a.record(handled("1")))).toBeDefined();

    const b = new RpcReader("t");
    b.start();
    expect(probeIn(b.record(failed("0", "No API key")))).toBeDefined();
  });

  it("tick() probes again after a busy answer (a run with no agent_settled)", () => {
    const r = runningTask();
    const out = r.record(settled);
    expect(closes(answer(r, out, true))).toBe(false);
    expect(probeIn(r.tick())).toBeDefined();
  });

  it("no probe after the close", () => {
    const r = runningTask();
    answer(r, r.record(settled), false);
    expect(r.closed).toBe(true);
    expect(writes(r.tick())).toEqual([]);
    expect(writes(r.record(settled))).toEqual([]);
  });
});

describe("Close rule", () => {
  it("an idle answer with no send due closes stdin", () => {
    const r = runningTask();
    expect(closes(answer(r, r.record(settled), false))).toBe(true);
    expect(r.closed).toBe(true);
  });

  it("agent_settled alone does not close (H2: a child extension can start a run)", () => {
    const r = runningTask();
    expect(closes(r.record(settled))).toBe(false);
    expect(r.closed).toBe(false);
  });

  it("a busy answer does not close", () => {
    const r = runningTask();
    expect(closes(answer(r, r.record(settled), true))).toBe(false);
  });

  it("an idle answer while a send is due does not close (a3: send at the settle)", () => {
    const r = runningTask();
    const out = r.record(settled);
    r.send("at the settle");
    expect(closes(answer(r, out, false))).toBe(false);
    expect(r.closed).toBe(false);
  });

  it("a send after the close is refused and writes nothing", () => {
    const r = runningTask();
    answer(r, r.record(settled), false);
    expect(r.send("late")).toEqual({ refused: expect.stringMatching(/closed/) });
  });

  it("a send after the exit is refused", () => {
    const r = runningTask();
    r.exit();
    expect(r.send("late")).toHaveProperty("refused");
  });
});

describe("Report at the exit", () => {
  it("the task is ok after an idle answer", () => {
    const r = runningTask();
    answer(r, r.record(settled), false);
    expect(r.exit()).toEqual([{ n: 0, result: "ok" }]);
  });

  it("F5: started but no idle answer is an error, also with exit code 0 (a4)", () => {
    const r = runningTask();
    const [s0] = r.exit();
    expect(s0).toMatchObject({ n: 0, result: "error" });
    expect(s0.why).toMatch(/not finish/);
  });

  it("a send with no response at the exit is an error", () => {
    const r = runningTask();
    r.send("x");
    expect(r.exit()[1]).toMatchObject({ n: 1, result: "error", why: expect.stringMatching(/no response/) });
  });

  it("a failed response is an error with the child message", () => {
    const r = runningTask();
    r.send("x");
    answer(r, r.record(failed("1", "Model not found")), true);
    expect(r.exit()[1]).toMatchObject({ n: 1, result: "error", why: expect.stringContaining("Model not found") });
  });

  it("a handled response is ok (an input handler took the send)", () => {
    const r = runningTask();
    r.send("x");
    r.record(handled("1"));
    expect(r.exit()[1]).toEqual({ n: 1, result: "ok" });
  });

  it("a send still in the last queue_update at the idle answer is an error", () => {
    // A custom run failed to start and left the queue (model C4).
    const r = runningTask();
    r.send("x");
    r.record(queue("[send 1] x"));
    r.record(queued("1"));
    const out = r.record(settled);
    expect(closes(answer(r, out, false))).toBe(true);
    const res = r.exit();
    expect(res[0]).toEqual({ n: 0, result: "ok" });
    expect(res[1]).toMatchObject({ n: 1, result: "error", why: expect.stringMatching(/queue/) });
  });
});

describe("Races from the model", () => {
  it("H1: started(1) comes before settled(0); the probe sees run 1 busy, no done", () => {
    const r = runningTask();
    r.send("x");
    r.record(started("1")); // run 0 ended, its slow settle emit still runs
    const out = r.record(settled); // the settle of run 0
    expect(closes(answer(r, out, true))).toBe(false);
    // crash before run 1 ends: send 1 must not be ok (Honest)
    expect(r.exit()[1]).toMatchObject({ n: 1, result: "error" });
  });

  it("H1: after the settle of run 1, an idle answer marks both done", () => {
    const r = runningTask();
    r.send("x");
    r.record(started("1"));
    answer(r, r.record(settled), true);
    expect(closes(answer(r, r.record(settled), false))).toBe(true);
    expect(r.exit()).toEqual([
      { n: 0, result: "ok" },
      { n: 1, result: "ok" },
    ]);
  });

  it("H2: a send queued into a custom run is done only after that run", () => {
    const r = runningTask();
    const out = r.record(settled); // run 0 ends, an extension starts a custom run
    r.send("x");
    expect(closes(answer(r, out, true))).toBe(false);
    r.record(queue("[send 1] x"));
    r.record(queued("1"));
    r.record(queue()); // the custom run takes send 1
    expect(closes(answer(r, r.record(settled), false))).toBe(true);
    expect(r.exit()[1]).toEqual({ n: 1, result: "ok" });
  });

  it("H2 crash: a queued send at the exit is an error (no_queue variant)", () => {
    const r = runningTask();
    r.send("x");
    r.record(queue("[send 1] x"));
    r.record(queued("1"));
    expect(r.exit()[1]).toMatchObject({ n: 1, result: "error" });
  });

  it("need_settle: a failed task gets a probe and a close (no hang)", () => {
    const r = new RpcReader("t");
    r.start();
    expect(closes(answer(r, r.record(failed("0", "No API key")), false))).toBe(true);
    expect(r.exit()[0]).toMatchObject({ n: 0, result: "error" });
  });
});

describe("Dialogs (R2)", () => {
  // rpc mode sets hasUI, so a dialog with no answer blocks the run.
  it("a dialog request gets a cancelled response at once", () => {
    const r = runningTask();
    for (const method of ["select", "confirm", "input", "editor"]) {
      expect(writes(r.record({ type: "extension_ui_request", id: `u-${method}`, method, title: "t" }))).toEqual([
        { type: "extension_ui_response", id: `u-${method}`, cancelled: true },
      ]);
    }
  });

  it("a fire-and-forget UI request gets no response", () => {
    const r = runningTask();
    expect(writes(r.record({ type: "extension_ui_request", id: "s", method: "setStatus", statusKey: "mcp" }))).toEqual([]);
  });

  it("no response after the close (stdin is closed)", () => {
    const r = runningTask();
    answer(r, r.record(settled), false);
    expect(writes(r.record({ type: "extension_ui_request", id: "u", method: "confirm", title: "t" }))).toEqual([]);
  });
});

// ── Replays of real pi --mode rpc transcripts ─────────────────────────────

const FIX = path.join(__dirname, "fixtures", "subagent-rpc");
const PREFIX = /^\[send \d+\] /;
const ANSWER_MS = 5; // a6: each get_state answer came in less than 5 ms

/**
 * Feed the "out" records of a transcript to the reader, in order. Prompts
 * that the transcript sent after the task go in through send(). A fake child
 * answers each probe ANSWER_MS later, from the stream: busy between
 * agent_start and agent_end. The get_state records of the transcript belong
 * to record.mjs, so the replay skips them.
 */
function replay(file: string) {
  const lines = fs
    .readFileSync(path.join(FIX, file), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
  const task = lines.find((l) => l.dir === "in" && l.rec.type === "prompt" && l.rec.id === "0").rec.message;
  const r = new RpcReader(task.replace(PREFIX, ""));
  let streaming = false;
  let probe: { rec: Record<string, unknown>; due: number } | undefined;
  let closedAt: number | undefined;
  const sent: Record<string, unknown>[] = [];

  const take = (out: Out[], t: number) => {
    for (const o of out) {
      if ("close" in o) {
        expect(streaming, `close at ${t} ms while the child streams`).toBe(false);
        closedAt = t;
      } else if (o.write.type === "get_state") probe = { rec: o.write, due: t + ANSWER_MS };
      else sent.push(o.write);
    }
  };
  const answerDue = (t: number) => {
    if (probe && probe.due <= t) {
      const p = probe;
      probe = undefined;
      take(r.record(state(p.rec, streaming)), p.due);
    }
  };

  take(r.start(), 0);
  for (const { t, dir, rec } of lines) {
    answerDue(t);
    if (dir === "in" && rec.type === "prompt" && rec.id !== "0") {
      const s = r.send(rec.message.replace(PREFIX, ""));
      expect(s, `send at ${t} ms`).toHaveProperty("out");
      take((s as any).out, t);
    } else if (dir === "out" && !(rec.type === "response" && rec.command === "get_state")) {
      if (rec.type === "agent_start") streaming = true;
      if (rec.type === "agent_end") streaming = false;
      take(r.record(rec), t);
    } else if (dir === "exit") {
      answerDue(Infinity);
    }
  }
  return { r, closedAt, sent, report: r.exit() };
}

describe("Replay of real transcripts", () => {
  it("a1 task: close after the idle answer, task ok", () => {
    const { closedAt, report } = replay("a1_task.jsonl");
    expect(closedAt).toBeGreaterThanOrEqual(3052);
    expect(report).toEqual([{ n: 0, result: "ok" }]);
  });

  it("a2 steer during a tool: the send writes the same prompt as the transcript, both ok", () => {
    const { closedAt, sent, report } = replay("a2_steer_running.jsonl");
    expect(sent[1]).toEqual({
      id: "1",
      type: "prompt",
      message: "[send 1] Also reply with the word SECOND.",
      streamingBehavior: "steer",
    });
    expect(closedAt).toBeGreaterThanOrEqual(9474);
    expect(report).toEqual([
      { n: 0, result: "ok" },
      { n: 1, result: "ok" },
    ]);
  });

  it("a3 send at the settle: no close at the first idle answer, both ok", () => {
    const { closedAt, report } = replay("a3_send_at_settle.jsonl");
    expect(closedAt).toBeGreaterThanOrEqual(6421);
    expect(report).toEqual([
      { n: 0, result: "ok" },
      { n: 1, result: "ok" },
    ]);
  });

  it("a4 EOF during a tool (exit code 0): no close by the reader, task error", () => {
    const { closedAt, report } = replay("a4_eof_running.jsonl");
    expect(closedAt).toBeUndefined();
    expect(report[0]).toMatchObject({ n: 0, result: "error" });
  });

  it("a6 slow settle emit: close only after agent_settled, task ok", () => {
    const { closedAt, report } = replay("a6_get_state.jsonl");
    expect(closedAt).toBeGreaterThanOrEqual(9508);
    expect(report).toEqual([{ n: 0, result: "ok" }]);
  });
});

// ── Runner in rpc mode, with a fake child ─────────────────────────────────

const FAKE = path.join(FIX, "fake-child.mjs");
const node = process.execPath;
const fake = (runner: Runner, mode: string, task = "hello", runMs = 50) => {
  process.env.FAKE_RUN_MS = String(runMs);
  try {
    return runner.start({ command: node, args: [FAKE, mode], cwd: process.cwd(), meta: { task }, rpc: { task } });
  } finally {
    delete process.env.FAKE_RUN_MS;
  }
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("Runner in rpc mode", () => {
  it("writes the task on stdin, closes stdin after the idle answer, and the child exits 0", async () => {
    const runner = new Runner();
    const { id, done } = fake(runner, "ok", "hello");
    const e = await done;
    expect(e.exitCode).toBe(0);
    expect(e.parsed.text).toBe("answer: [send 0] hello");
    expect(e.sends).toEqual([{ n: 0, result: "ok" }]);
    expect(toText(id, e).isError).toBe(false);
    expect(runner.get(id)?.state).toBe("done");
  });

  it("send() to a running child goes into its run; both sends are ok", async () => {
    const runner = new Runner();
    const { id, done } = fake(runner, "ok", "first", 300);
    await sleep(100);
    expect(runner.send(id, "second")).toEqual({ n: 1 });
    const e = await done;
    expect(e.sends).toEqual([
      { n: 0, result: "ok" },
      { n: 1, result: "ok" },
    ]);
    expect(e.parsed.text).toBe("answer: [send 1] second");
  });

  it("send() after the exit, or to an unknown id, is refused", async () => {
    const runner = new Runner();
    const { id, done } = fake(runner, "ok");
    await done;
    expect(runner.send(id, "late")).toHaveProperty("refused");
    expect(runner.send("sub-none", "x")).toHaveProperty("refused");
  });

  it("F5: an exit with code 0 but no finished run is an error", async () => {
    const runner = new Runner();
    const { id, done } = fake(runner, "die");
    const e = await done;
    expect(e.exitCode).toBe(0);
    const r = toText(id, e);
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/did not finish/);
    expect(runner.get(id)?.state).toBe("failed");
  });

  it("the timer probes a run that ends with no agent_settled, so the child exits", async () => {
    const runner = new Runner({ tickMs: 50 });
    const { done } = fake(runner, "nosettle");
    const e = await Promise.race([done, sleep(3000).then(() => "hang" as const)]);
    expect(e).not.toBe("hang");
    expect((e as any).sends).toEqual([{ n: 0, result: "ok" }]);
  });

  it("R2: a dialog gets a cancelled answer, so the run does not block", async () => {
    const runner = new Runner();
    const { done } = fake(runner, "dialog");
    const e = await Promise.race([done, sleep(3000).then(() => "hang" as const)]);
    expect(e).not.toBe("hang");
    expect((e as any).parsed.text).toContain("(dialog cancelled)");
  });

  it("R3: a send to a child with a closed stdin does not stop the parent", async () => {
    const runner = new Runner();
    const { id, done } = fake(runner, "nostdin");
    await sleep(150);
    runner.send(id, "into a dead pipe");
    const e = await done;
    expect(e.sends?.[1]).toMatchObject({ n: 1, result: "error" });
  });

  it("kill during a send: the result is killed and the send is an error", async () => {
    const runner = new Runner({ killGraceMs: 200 });
    const { id, done } = fake(runner, "ok", "long", 5000);
    await sleep(100);
    runner.send(id, "more");
    runner.kill(id);
    const e = await done;
    expect(e.killed).toBe(true);
    expect(e.sends?.[1]).toMatchObject({ n: 1, result: "error" });
  });
});

describe("subagent_ctl send (ctlSend)", () => {
  it("sends to a running child and says which send number it got", async () => {
    const runner = new Runner();
    const { id, done } = fake(runner, "ok", "first", 300);
    await sleep(100);
    const r = ctlSend(runner, id, "second");
    expect(r.isError).toBe(false);
    expect(r.text).toMatch(new RegExp(`^Sent to ${id} as send 1\\.`));
    expect((await done).sends?.[1]).toEqual({ n: 1, result: "ok" });
  });

  it("needs a message", () => {
    expect(ctlSend(new Runner(), "sub-1", "")).toEqual({ text: expect.stringMatching(/needs a message/), isError: true });
  });

  it("an unknown id is an error", () => {
    expect(ctlSend(new Runner(), "sub-none", "x")).toEqual({ text: "Unknown subagent sub-none", isError: true });
  });

  it("a finished child: the error tells how to resume its session", async () => {
    const runner = new Runner();
    process.env.FAKE_RUN_MS = "10";
    const { id, done } = runner.start({ command: node, args: [FAKE, "ok"], cwd: process.cwd(), meta: { task: "t", session: "review" }, rpc: { task: "t" } });
    delete process.env.FAKE_RUN_MS;
    await done;
    const r = ctlSend(runner, id, "x");
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/not running/);
    expect(r.text).toMatch(/session "review"/);
  });
});

describe("Result text: sends after the task", () => {
  const usage = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, cost: 0, turns: 1 };
  const exit = (sends: Exit["sends"]): Exit => ({
    exitCode: 0, signal: null, stderr: "", killed: false, sends,
    parsed: { text: "the answer", model: "m", usage, stopReason: "stop" },
  });

  it("lists each send that is an error, with its reason", () => {
    const r = toText("sub-1", exit([
      { n: 0, result: "ok" },
      { n: 1, result: "ok" },
      { n: 2, result: "error", why: "no response from the child" },
    ]));
    expect(r.isError).toBe(false);
    expect(r.text).toContain("[send 2 got no answer: no response from the child]");
    expect(r.text).not.toContain("send 1");
  });

  it("adds nothing when all sends are ok", () => {
    expect(toText("sub-1", exit([{ n: 0, result: "ok" }, { n: 1, result: "ok" }])).text).not.toMatch(/send \d/);
  });
});

describe("Answer of all runs (R4)", () => {
  const msg = (text: string) => JSON.stringify({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text }], usage: {} } });
  const end = JSON.stringify({ type: "agent_end", messages: [] });

  it("joins the last text of each run; inside a run the last text wins", () => {
    expect(parseOutput([msg("plan"), msg("ONE"), end, msg("TWO"), end].join("\n")).text).toBe("ONE\n\nTWO");
  });

  it("a run with no text adds nothing", () => {
    expect(parseOutput([msg("ONE"), end, end].join("\n")).text).toBe("ONE");
  });

  it("a3 (real): a send at the settle starts run 2; both answers are kept", () => {
    const out = fs.readFileSync(path.join(FIX, "a3_send_at_settle.jsonl"), "utf8").trim().split("\n")
      .map((l) => JSON.parse(l)).filter((l) => l.dir === "out").map((l) => JSON.stringify(l.rec));
    const text = parseOutput(out.join("\n")).text;
    expect(text.split("\n\n")).toHaveLength(2);
    expect(text).toMatch(/ONE[\s\S]*\n\n[\s\S]*TWO/);
  });

  it("Runner: a run that a child extension starts after the settle (H2) is waited for and kept", async () => {
    const runner = new Runner();
    const { done } = fake(runner, "custom", "hello", 100);
    const e = await done;
    expect(e.sends).toEqual([{ n: 0, result: "ok" }]);
    expect(e.parsed.text).toBe("answer: [send 0] hello\n\ncustom answer");
  });
});
