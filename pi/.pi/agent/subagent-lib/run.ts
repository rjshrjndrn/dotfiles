import { spawn, type ChildProcess } from "node:child_process";

export type Task = { task: string; model?: string; tools?: string };
export type Parent = { model?: string; thinking?: string };
export type Usage = { input: number; output: number; cost: number; turns: number };
export type Parsed = { text: string; model?: string; usage: Usage; error?: string; stopReason?: string };
export type Exit = { exitCode: number | null; signal: string | null; stdout: string; stderr: string; killed: boolean };

export function buildArgs(t: Task, parent: Parent): string[] {
  const args = ["--mode", "json", "-p", "--no-session"];
  const model = t.model ?? parent.model;
  if (model) args.push("--model", model);
  if (!t.model && parent.thinking) args.push("--thinking", parent.thinking);
  if (t.tools) args.push("--tools", t.tools);
  args.push(`Task: ${t.task}`); // a leading "-" or "@" would be parsed as a flag or file
  return args;
}

export function parseOutput(stdout: string): Parsed {
  const r: Parsed = { text: "", usage: { input: 0, output: 0, cost: 0, turns: 0 } };
  for (const line of stdout.split("\n")) {
    let ev: any;
    try {
      ev = JSON.parse(line);
    } catch {
      continue;
    }
    const m = ev?.type === "message_end" ? ev.message : undefined;
    if (m?.role !== "assistant") continue;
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
  return r;
}

const costLine = (id: string, r: Parsed) =>
  `[${id}: ${r.model ?? "?"}, ${r.usage.input} in / ${r.usage.output} out, $${r.usage.cost.toFixed(2)}]`;

export function formatResult(id: string, r: Parsed): string {
  return `${r.text}\n\n${costLine(id, r)}`;
}

/** Turn a finished child into the text the main agent sees. */
export function toText(id: string, e: Exit): { text: string; isError: boolean } {
  const r = parseOutput(e.stdout);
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
  private children = new Map<string, () => void>();
  private entries = new Map<string, Entry>();
  /** Called after a child starts or ends. */
  onChange?: () => void;
  constructor(private opts: { killGraceMs?: number } = {}) {}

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
    const kill = this.children.get(id);
    kill?.();
    return !!kill;
  }

  start(o: { command: string; args: string[]; cwd: string; meta?: { model?: string; task: string } }): {
    id: string;
    done: Promise<Exit>;
  } {
    const id = `sub-${++this.seq}`;
    const entry: Entry = { id, model: o.meta?.model, task: o.meta?.task ?? "", cwd: o.cwd, startedAt: Date.now(), state: "running" };
    this.entries.set(id, entry);
    const child = spawn(o.command, o.args, { cwd: o.cwd, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let killed = false;
    child.stdout!.on("data", (d) => (stdout += d));
    child.stderr!.on("data", (d) => (stderr += d));
    const kill = () => {
      killed = true;
      child.kill("SIGTERM");
      setTimeout(() => child.exitCode === null && child.signalCode === null && child.kill("SIGKILL"), this.opts.killGraceMs ?? 5000).unref();
    };
    this.children.set(id, kill);
    this.onChange?.();
    const done = new Promise<Exit>((resolve) => {
      const finish = (exitCode: number | null, signal: string | null = null) => {
        if (!this.children.delete(id)) return; // "error" and "close" can both fire
        const cost = parseOutput(stdout).usage.cost;
        Object.assign(entry, {
          state: killed ? "killed" : exitCode === 0 ? "done" : "failed",
          endedAt: Date.now(),
          exitCode,
          cost: cost || undefined,
        });
        resolve({ exitCode, signal, stdout, stderr, killed });
        this.onChange?.();
      };
      child.on("close", finish);
      child.on("error", (e) => {
        stderr += String(e);
        finish(null);
      });
    });
    return { id, done };
  }

  killAll(): void {
    for (const kill of this.children.values()) kill();
  }
}
