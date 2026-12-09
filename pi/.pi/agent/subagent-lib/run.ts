import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";

export type Task = { task: string; model?: string; tools?: string };
export type Parent = { model?: string; thinking?: string };
export type Usage = { input: number; output: number; cost: number; turns: number };
export type Parsed = { text: string; model?: string; usage: Usage; error?: string; stopReason?: string };
export type Exit = { exitCode: number | null; signal: string | null; parsed: Parsed; stderr: string; killed: boolean };

const MAX_BYTES = 50_000;
const REPEATS = /^\{"type":"(message_update|message_start|tool_execution_update|turn_end|agent_end)"/;
const STDERR_TAIL = 4000;

export function buildArgs(t: Task, parent: Parent): string[] {
  const args = ["--mode", "json", "-p", "--no-session"];
  const model = t.model ?? parent.model;
  if (model) args.push("--model", model);
  if (!t.model && parent.thinking) args.push("--thinking", parent.thinking);
  if (t.tools) args.push("--tools", t.tools);
  args.push(`Task: ${t.task}`); // a leading "-" or "@" would be parsed as a flag or file
  return args;
}

const newParsed = (): Parsed => ({ text: "", usage: { input: 0, output: 0, cost: 0, turns: 0 } });

/** Fold one JSON-mode line into r. Only assistant message_end events count. */
function parseLine(r: Parsed, line: string): void {
  let ev: any;
  try {
    ev = JSON.parse(line);
  } catch {
    return;
  }
  const m = ev?.type === "message_end" ? ev.message : undefined;
  if (m?.role !== "assistant") return;
  r.usage.turns++;
  r.usage.input += m.usage?.input ?? 0;
  r.usage.output += m.usage?.output ?? 0;
  r.usage.cost += m.usage?.cost?.total ?? 0;
  r.model ??= m.model;
  const text = (m.content ?? []).find((p: any) => p.type === "text")?.text;
  if (text) r.text = text;
  r.stopReason = m.stopReason;
  r.error = m.stopReason === "error" ? (m.errorMessage ?? "error") : undefined;
}

export function parseOutput(stdout: string): Parsed {
  const r = newParsed();
  for (const line of stdout.split("\n")) parseLine(r, line);
  return r;
}

/** Cut to maxBytes of UTF-8 without splitting a character. */
function cutBytes(text: string, maxBytes: number): string {
  const total = Buffer.byteLength(text);
  if (total <= maxBytes) return text;
  const head = Buffer.from(text).subarray(0, maxBytes).toString().replace(/\uFFFD+$/, "");
  return `${head}\n\n[truncated: ${total} bytes, showing first ${maxBytes}]`;
}

const costLine = (id: string, r: Parsed) =>
  `[${id}: ${r.model ?? "?"}, ${r.usage.input} in / ${r.usage.output} out, $${r.usage.cost.toFixed(2)}]`;

export function formatResult(id: string, r: Parsed): string {
  return `${r.text}\n\n${costLine(id, r)}`;
}

/** Turn a finished child into the text the main agent sees. */
export function toText(id: string, e: Exit): { text: string; isError: boolean } {
  const r = { ...e.parsed, text: cutBytes(e.parsed.text, MAX_BYTES) };
  const cost = r.usage.turns ? `\n\n${costLine(id, r)}` : "";
  if (e.killed) return { text: `[${id}] killed${cost}`, isError: true };
  // JSON mode exits 0 on every stop reason, so check the stop reason and text too.
  if (e.exitCode !== 0 || r.error || r.stopReason === "aborted" || !r.text) {
    const why =
      r.error ||
      (r.stopReason === "aborted" ? "aborted" : "") ||
      e.stderr.trim().slice(-2000) ||
      (e.signal ? `terminated by ${e.signal}` : "no output");
    return { text: `[${id}] failed (exit ${e.exitCode}): ${why}${cost}`, isError: true };
  }
  if (r.stopReason === "length") return { text: `${r.text}\n\n[answer cut at the output token limit]\n${costLine(id, r)}`, isError: false };
  return { text: formatResult(id, r), isError: false };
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
};

const short = (model?: string) => model?.split("/").pop() ?? "default";

const age = (ms: number) => {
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

/** Footer text for running children, undefined when none run. */
export function formatStatus(entries: Entry[]): string | undefined {
  const run = entries.filter((e) => e.state === "running");
  if (!run.length) return undefined;
  const shown = run.slice(0, 3).map((e) => `${e.id} ${short(e.model)}`);
  if (run.length > 3) shown.push(`+${run.length - 3} more`);
  return `⧗ ${run.length} subagent${run.length > 1 ? "s" : ""}: ${shown.join(", ")}`;
}

export class Runner {
  private seq = 0;
  private children = new Map<string, { kill: (graceMs?: number) => void; done: Promise<Exit> }>();
  private entries = new Map<string, Entry>();
  /** Called after a child starts or ends. */
  onChange?: () => void;
  constructor(private opts: { killGraceMs?: number; logDir?: string } = {}) {}

  running(): number {
    return this.children.size;
  }

  list(): Entry[] {
    return [...this.entries.values()];
  }

  get(id: string): Entry | undefined {
    return this.entries.get(id);
  }

  /** Kill one running child. False if unknown or already finished. */
  kill(id: string): boolean {
    const c = this.children.get(id);
    c?.kill();
    return !!c;
  }

  start(o: { command: string; args: string[]; cwd: string; meta?: { model?: string; task: string } }): {
    id: string;
    done: Promise<Exit>;
  } {
    // Unique across sessions: per-process seq + ms timestamp + random.
    const id = `sub-${++this.seq}-${Date.now().toString(36)}-${randomBytes(2).toString("hex")}`;
    const entry: Entry = { id, model: o.meta?.model, task: o.meta?.task ?? "", cwd: o.cwd, startedAt: Date.now(), state: "running" };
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
    // These repeat data already in message_end / tool_execution_end and made up ~80% of the file.
    const logOut = (line: string) => line && !REPEATS.test(line) && log(line);
    try {
      mkdirSync(logDir, { recursive: true });
    } catch {}
    const child = spawn(o.command, o.args, {
      cwd: o.cwd,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, PI_SUBAGENT: "1" },
    });
    // Parse lines as they arrive so the full JSON stream is never held in memory.
    const parsed = newParsed();
    let partial = "";
    let stderr = "";
    let killed = false;
    child.stdout!.setEncoding("utf8"); // decode across chunk boundaries
    child.stderr!.setEncoding("utf8");
    child.stdout!.on("data", (d: string) => {
      const lines = (partial + d).split("\n");
      partial = lines.pop()!;
      for (const line of lines) {
        parseLine(parsed, line);
        logOut(line);
      }
    });
    child.stderr!.on("data", (d: string) => {
      stderr = (stderr + d).slice(-STDERR_TAIL);
      log(JSON.stringify({ type: "stderr", text: d }));
    });
    const kill = (graceMs = this.opts.killGraceMs ?? 5000) => {
      killed = true;
      child.kill("SIGTERM");
      setTimeout(() => child.exitCode === null && child.signalCode === null && child.kill("SIGKILL"), graceMs).unref();
    };
    const done = new Promise<Exit>((resolve) => {
      const finish = (exitCode: number | null, signal: string | null = null) => {
        if (!this.children.delete(id)) return; // "error" and "close" can both fire
        parseLine(parsed, partial);
        logOut(partial);
        const cost = parsed.usage.cost;
        Object.assign(entry, {
          state: killed ? "killed" : exitCode === 0 ? "done" : "failed",
          endedAt: Date.now(),
          exitCode,
          cost: cost || undefined,
        });
        resolve({ exitCode, signal, parsed, stderr, killed });
        this.onChange?.();
      };
      child.on("close", finish);
      child.on("error", (e) => {
        stderr = (stderr + String(e)).slice(-STDERR_TAIL);
        finish(null);
      });
    });
    this.children.set(id, { kill, done });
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
