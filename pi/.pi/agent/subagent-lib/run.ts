import { spawn, type ChildProcess } from "node:child_process";

export type Task = { task: string; model?: string; tools?: string };
export type Parent = { model?: string; thinking?: string };
export type Usage = { input: number; output: number; cost: number; turns: number };
export type Parsed = { text: string; model?: string; usage: Usage; error?: string };
export type Exit = { exitCode: number | null; stdout: string; stderr: string; killed: boolean };

export function buildArgs(t: Task, parent: Parent): string[] {
  const args = ["--mode", "json", "-p", "--no-session"];
  const model = t.model ?? parent.model;
  if (model) args.push("--model", model);
  if (!t.model && parent.thinking) args.push("--thinking", parent.thinking);
  if (t.tools) args.push("--tools", t.tools);
  args.push(t.task);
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
    r.error = m.stopReason === "error" ? (m.errorMessage ?? "error") : undefined;
  }
  return r;
}

export function formatResult(id: string, r: Parsed): string {
  const u = r.usage;
  return `${r.text}\n\n[${id}: ${r.model ?? "?"}, ${u.input} in / ${u.output} out, $${u.cost.toFixed(2)}]`;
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

export class Runner {
  private seq = 0;
  private children = new Map<ChildProcess, () => void>();
  constructor(private opts: { killGraceMs?: number } = {}) {}

  running(): number {
    return this.children.size;
  }

  start(o: { command: string; args: string[]; cwd: string }): { id: string; done: Promise<Exit> } {
    const id = `sub-${++this.seq}`;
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
    this.children.set(child, kill);
    const done = new Promise<Exit>((resolve) => {
      const finish = (exitCode: number | null) => {
        this.children.delete(child);
        resolve({ exitCode, stdout, stderr, killed });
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
