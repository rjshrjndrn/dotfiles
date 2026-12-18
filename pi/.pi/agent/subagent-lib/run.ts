import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { type Activity, callLabel, errorSummary } from "../omp-lib/line.ts";
import { RpcReader, type Out, type SendResult } from "./rpc-reader.ts";

export type Task = { task: string; model?: string; tools?: string; sessionFile?: string };
export type Parent = { model?: string; thinking?: string };
export type Usage = { input: number; cacheRead: number; cacheWrite: number; output: number; cost: number; turns: number };
/** text: the last assistant text of each run, joined. earlier: the text of the runs that ended. */
export type Parsed = { text: string; model?: string; usage: Usage; error?: string; stopReason?: string; earlier?: string };
/** sends: rpc mode only, one result for each send (send 0 is the task). */
export type Exit = { exitCode: number | null; signal: string | null; parsed: Parsed; stderr: string; killed: boolean; sends?: SendResult[] };

const MAX_BYTES = 50_000;
const REPEATS = /^\{"type":"(message_update|message_start|tool_execution_update|turn_end|agent_end)"/;
const STDERR_TAIL = 4000;

// Deferred tools, hidden skills and MCP tools are reachable only through
// tool_search. A plain allowlist replaces the defaults, so add it there.
// A +/- list keeps the defaults, which have it.
function withToolSearch(tools: string): string {
  const names = tools.split(",").map((s) => s.trim());
  if (names.every((n) => /^[+-]/.test(n)) || names.includes("tool_search")) return tools;
  return `${tools},tool_search`;
}

export function buildArgs(t: Task, parent: Parent): string[] {
  // The task goes in on stdin as send 0 (RpcReader), so it is not in argv.
  const args = ["--mode", "rpc", ...(t.sessionFile ? ["--session", t.sessionFile] : ["--no-session"])];
  const model = t.model ?? parent.model;
  if (model) args.push("--model", model);
  if (!t.model && parent.thinking) args.push("--thinking", parent.thinking);
  if (t.tools) args.push("--tools", withToolSearch(t.tools));
  return args;
}

const newParsed = (): Parsed => ({ text: "", usage: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, cost: 0, turns: 0 } });

const parseJson = (line: string): any => {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
};

/** Fold one JSON-mode event into r. Only assistant message_end events count. */
function foldUsage(r: Parsed, ev: any): void {
  // A send can start a new run; its answer must not replace the answer of the run before (R4).
  if (ev?.type === "agent_end") r.earlier = r.text;
  const m = ev?.type === "message_end" ? ev.message : undefined;
  if (m?.role !== "assistant") return;
  r.usage.turns++;
  r.usage.input += m.usage?.input ?? 0;
  r.usage.cacheRead += m.usage?.cacheRead ?? 0;
  r.usage.cacheWrite += m.usage?.cacheWrite ?? 0;
  r.usage.output += m.usage?.output ?? 0;
  r.usage.cost += m.usage?.cost?.total ?? 0;
  r.model ??= m.model;
  const text = (m.content ?? []).find((p: any) => p.type === "text")?.text;
  if (text) r.text = r.earlier ? `${r.earlier}\n\n${text}` : text;
  r.stopReason = m.stopReason;
  r.error = m.stopReason === "error" ? (m.errorMessage ?? "error") : undefined;
}

export function parseOutput(stdout: string): Parsed {
  const r = newParsed();
  for (const line of stdout.split("\n")) foldUsage(r, parseJson(line));
  return r;
}

/** Cut to maxBytes of UTF-8 without splitting a character. */
function cutBytes(text: string, maxBytes: number): string {
  const total = Buffer.byteLength(text);
  if (total <= maxBytes) return text;
  const head = Buffer.from(text).subarray(0, maxBytes).toString().replace(/\uFFFD+$/, "");
  return `${head}\n\n[truncated: ${total} bytes, showing first ${maxBytes}]`;
}

/** "in" is the full input; the cache split shows whether a resumed child used the cache. */
const costLine = (id: string, r: Parsed) => {
  const { input, cacheRead, cacheWrite, output, cost } = r.usage;
  const split = cacheRead || cacheWrite ? ` (${cacheRead} cache read, ${cacheWrite} cache write)` : "";
  return `[${id}: ${r.model ?? "?"}, ${input + cacheRead + cacheWrite} in${split} / ${output} out, $${cost.toFixed(2)}]`;
};

export function formatResult(id: string, r: Parsed): string {
  return `${r.text}\n\n${costLine(id, r)}`;
}

/** Turn a finished child into the text the main agent sees. */
export function toText(id: string, e: Exit): { text: string; isError: boolean } {
  const r = { ...e.parsed, text: cutBytes(e.parsed.text, MAX_BYTES) };
  const cost = r.usage.turns ? `\n\n${costLine(id, r)}` : "";
  if (e.killed) return { text: `[${id}] killed${cost}`, isError: true };
  // F5: an EOF or a crash aborts the run and the child still exits 0.
  const task = e.sends?.[0]?.result === "error" ? e.sends[0].why : undefined;
  // pi exits 0 on every stop reason, so check the stop reason and text too.
  if (task || e.exitCode !== 0 || r.error || r.stopReason === "aborted" || !r.text) {
    const why =
      r.error ||
      task ||
      (r.stopReason === "aborted" ? "aborted" : "") ||
      e.stderr.trim().slice(-2000) ||
      (e.signal ? `terminated by ${e.signal}` : "no output");
    return { text: `[${id}] failed (exit ${e.exitCode}): ${why}${cost}`, isError: true };
  }
  // The task is done, but a later send can still have no answer (e.g. EOF or a crash).
  const lost = (e.sends ?? []).filter((s) => s.n > 0 && s.result === "error").map((s) => `[send ${s.n} got no answer: ${s.why}]`);
  if (lost.length) r.text = `${r.text}\n\n${lost.join("\n")}`;
  if (r.stopReason === "length") return { text: `${r.text}\n\n[answer cut at the output token limit]\n${costLine(id, r)}`, isError: false };
  return { text: formatResult(id, r), isError: false };
}

/** subagent_ctl send: give a running child a message. */
export function ctlSend(runner: Runner, id: string, message: string): { text: string; isError: boolean } {
  if (!message) return { text: "send needs a message", isError: true };
  const e = runner.get(id);
  if (!e) return { text: `Unknown subagent ${id}`, isError: true };
  const r = runner.send(id, message);
  if ("refused" in r) {
    const resume = e.session ? ` Call subagent with session "${e.session}" to resume its context.` : "";
    return { text: `${id} is not running (${e.state}).${resume}`, isError: true };
  }
  return {
    text: `Sent to ${id} as send ${r.n}. It goes into the current run, or starts a new run. The answer comes in the result of ${id}.`,
    isError: false,
  };
}

/** Wait for the child, but stop waiting on abort (Esc) and leave it running. */
export function waitOrDetach(done: Promise<Exit>, signal?: AbortSignal): Promise<Exit | "detached"> {
  if (signal?.aborted) return Promise.resolve("detached");
  return new Promise((resolve) => {
    const onAbort = () => resolve("detached");
    signal?.addEventListener("abort", onAbort, { once: true });
    done.then((e) => {
      signal?.removeEventListener("abort", onAbort);
      resolve(e);
    });
  });
}

export type Call = Activity & { id: string };
const KEEP_CALLS = 3;

/** Fold one tool event into a child's last calls; true when they changed. */
export function foldCall(e: { calls: Call[]; callCount: number }, ev: any, now: number): boolean {
  if (!ev?.toolCallId) return false;
  if (ev.type === "tool_execution_start") {
    e.calls.push({ id: ev.toolCallId, tool: ev.toolName ?? "?", label: callLabel(ev.args, true), time: now, status: "pending" });
    e.callCount++;
    if (e.calls.length > KEEP_CALLS) {
      // A call that still runs must stay visible, so the oldest finished call goes first.
      const done = e.calls.findIndex((c) => c.status !== "pending");
      e.calls.splice(done === -1 ? 0 : done, 1);
    }
    return true;
  }
  const c = ev.type === "tool_execution_end" ? e.calls.find((x) => x.id === ev.toolCallId) : undefined;
  if (!c) return false;
  c.status = ev.isError ? "error" : "ok";
  c.durationMs = ev.durationMs ?? now - (c.time ?? now); // absent when the tool did not run
  if (ev.isError) {
    const text = (ev.result?.content ?? []).filter((p: any) => p?.type === "text").map((p: any) => p.text).join("\n");
    c.error = errorSummary(text);
  }
  return true;
}

export type State = "running" | "done" | "failed" | "killed";
export type Entry = {
  id: string;
  model?: string;
  task: string;
  cwd: string;
  startedAt: number;
  state: State;
  endedAt?: number;
  exitCode?: number | null;
  cost?: number;
  log?: string;
  /** A named session keeps its file across calls. */
  session?: string;
  sessionFile?: string;
  /** Last calls while running (empty when finished), and the total. */
  calls: Call[];
  callCount: number;
};

export const short = (model?: string) => model?.split("/").pop() ?? "default";

export const age = (ms: number) => {
  const s = Math.floor(ms / 1000);
  return s >= 60 ? `${Math.floor(s / 60)}m${s % 60}s` : `${s}s`;
};

export function formatEntry(e: Entry, now: number): string {
  const model = short(e.model);
  const flat = e.task.replace(/\s+/g, " ");
  const task = flat.length > 80 ? `${flat.slice(0, 80)}…` : flat;
  let s = `${e.id} ${e.state} ${age((e.endedAt ?? now) - e.startedAt)} ${model} "${task}"`;
  if (e.state !== "running") s += ` exit ${e.exitCode}`;
  if (e.cost !== undefined) s += ` $${e.cost.toFixed(2)}`;
  if (e.log) s += ` log ${e.log}`;
  return s;
}

export class Runner {
  private seq = 0;
  private children = new Map<string, { kill: (graceMs?: number) => void; done: Promise<Exit>; send?: (text: string) => { n: number } | { refused: string } }>();
  private entries = new Map<string, Entry>();
  /** Called after a child starts or ends. */
  onChange?: () => void;
  /** tickMs: rpc mode, how often to ask an idle-looking child for its state (a run with no agent_settled). */
  constructor(private opts: { killGraceMs?: number; logDir?: string; tickMs?: number } = {}) {}

  running(): number {
    return this.children.size;
  }

  list(): Entry[] {
    return [...this.entries.values()];
  }

  get(id: string): Entry | undefined {
    return this.entries.get(id);
  }

  /** The running child on this session file: two writers would break it. */
  busy(sessionFile: string): string | undefined {
    return this.list().find((e) => e.state === "running" && e.sessionFile === sessionFile)?.id;
  }

  /** Send a message to a running rpc child. It goes into the current run, or starts a new run. */
  send(id: string, text: string): { n: number } | { refused: string } {
    const c = this.children.get(id);
    if (!c?.send) return { refused: `${id} is not a running rpc subagent` };
    return c.send(text);
  }

  /** Kill one running child. False if unknown or already finished. */
  kill(id: string): boolean {
    const c = this.children.get(id);
    c?.kill();
    return !!c;
  }

  /** rpc: the child speaks pi --mode rpc; rpc.task goes in on stdin as send 0. */
  start(o: { command: string; args: string[]; cwd: string; meta?: { model?: string; task: string; session?: string; sessionFile?: string }; rpc?: { task: string } }): {
    id: string;
    done: Promise<Exit>;
  } {
    // Unique across sessions: per-process seq + ms timestamp + random.
    const id = `sub-${++this.seq}-${Date.now().toString(36)}-${randomBytes(2).toString("hex")}`;
    const entry: Entry = { id, model: o.meta?.model, task: o.meta?.task ?? "", session: o.meta?.session, sessionFile: o.meta?.sessionFile, cwd: o.cwd, startedAt: Date.now(), state: "running", calls: [], callCount: 0 };
    this.entries.set(id, entry);
    if (!existsSync(o.cwd)) {
      // spawn would report ENOENT for the binary, which hides the real cause
      Object.assign(entry, { state: "failed", endedAt: Date.now(), exitCode: null });
      const stderr = `cwd does not exist: ${o.cwd}`;
      return { id, done: Promise.resolve({ exitCode: null, signal: null, parsed: newParsed(), stderr, killed: false }) };
    }
    const logDir = this.opts.logDir ?? `${tmpdir()}/pi-subagents`;
    entry.log = `${logDir}/${id}.jsonl`;
    // Best effort: a log write failure must not break the run.
    const log = (line: string) => {
      try {
        appendFileSync(entry.log!, `${line}\n`);
      } catch {}
    };
    // REPEATS repeat data already in message_end / tool_execution_end and made up ~80% of the log.
    try {
      mkdirSync(logDir, { recursive: true });
    } catch {}
    const child = spawn(o.command, o.args, {
      cwd: o.cwd,
      stdio: [o.rpc ? "pipe" : "ignore", "pipe", "pipe"],
      env: { ...process.env, PI_SUBAGENT: "1" },
    });
    const reader = o.rpc ? new RpcReader(o.rpc.task) : undefined;
    const act = (out: Out[]) => {
      for (const a of out) {
        if ("close" in a) child.stdin?.end();
        else if (child.stdin?.writable) child.stdin.write(`${JSON.stringify(a.write)}\n`);
      }
    };
    // Parse lines as they arrive so the full JSON stream is never held in memory.
    const parsed = newParsed();
    const onLine = (line: string) => {
      if (line.startsWith('{"type":"agent_end"')) foldUsage(parsed, { type: "agent_end" }); // the run boundary; the line itself is large
      if (!line || REPEATS.test(line)) return; // no fold needs them; tool_execution_update can be large
      log(line);
      const ev = parseJson(line);
      foldUsage(parsed, ev);
      if (reader) act(reader.record(ev));
      if (foldCall(entry, ev, Date.now())) this.onChange?.();
    };
    let partial = "";
    let stderr = "";
    let killed = false;
    child.stdout!.setEncoding("utf8"); // decode across chunk boundaries
    child.stderr!.setEncoding("utf8");
    child.stdout!.on("data", (d: string) => {
      const lines = (partial + d).split("\n");
      partial = lines.pop()!;
      for (const line of lines) onLine(line);
    });
    child.stderr!.on("data", (d: string) => {
      stderr = (stderr + d).slice(-STDERR_TAIL);
      log(JSON.stringify({ type: "stderr", text: d }));
    });
    // R3: a write to a child that closed its stdin gives EPIPE; with no handler, it stops the main pi.
    child.stdin?.on("error", (e) => {
      stderr = (stderr + `stdin: ${e}`).slice(-STDERR_TAIL);
      log(JSON.stringify({ type: "stderr", text: `stdin: ${e}` }));
    });
    const timer = reader ? setInterval(() => act(reader.tick()), this.opts.tickMs ?? 2000) : undefined;
    timer?.unref();
    if (reader) act(reader.start());
    const kill = (graceMs = this.opts.killGraceMs ?? 5000) => {
      killed = true;
      child.kill("SIGTERM");
      setTimeout(() => child.exitCode === null && child.signalCode === null && child.kill("SIGKILL"), graceMs).unref();
    };
    const done = new Promise<Exit>((resolve) => {
      const finish = (exitCode: number | null, signal: string | null = null) => {
        if (!this.children.delete(id)) return; // "error" and "close" can both fire
        onLine(partial);
        clearInterval(timer);
        const sends = reader?.exit();
        const cost = parsed.usage.cost;
        Object.assign(entry, {
          state: killed ? "killed" : exitCode === 0 && sends?.[0]?.result !== "error" ? "done" : "failed",
          endedAt: Date.now(),
          exitCode,
          cost: cost || undefined,
          calls: [],
        });
        resolve({ exitCode, signal, parsed, stderr, killed, sends });
        this.onChange?.();
      };
      child.on("close", finish);
      child.on("error", (e) => {
        stderr = (stderr + String(e)).slice(-STDERR_TAIL);
        finish(null);
      });
    });
    const send = reader
      ? (text: string) => {
          const r = reader.send(text);
          if ("refused" in r) return r;
          act(r.out);
          return { n: r.n };
        }
      : undefined;
    this.children.set(id, { kill, done, send });
    this.onChange?.();
    return { id, done };
  }

  /** SIGTERM all children, SIGKILL after graceMs, resolve when all have closed. */
  async shutdown(graceMs = 2000): Promise<void> {
    const all = [...this.children.values()];
    for (const c of all) c.kill(graceMs);
    await Promise.all(all.map((c) => c.done));
  }
}
