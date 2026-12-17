/**
 * Pure logic for /restart-self and /restart-all. pi cannot start itself
 * again, so restartPlan() gives the commands for a detached helper that
 * starts "pi --session <file>" in the same tmux pane after the old pi exits.
 * See __tests__/reload-all-restart.test.ts for the rules.
 * Parent lookup design: model/RestartParent.tla.
 */

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { basename } from "node:path";

export type RestartInput = {
  pid: number;
  /** Undefined when pi has no session file yet: the restart starts a new session. */
  sessionFile?: string;
  /** $TMUX_PANE */
  pane?: string;
  /** parentComm(ppid): a name, or a path on macOS */
  parent: string;
  cwd: string;
};

/** setup: argv lists to run before pi exits. helper: sh script to run detached. */
export type RestartPlan = { action: "restart"; setup: string[][]; helper: string } | { action: "skip"; reason: string };

export type LogEntry = { pid: number; pane?: string; action: "restart" | "skip" | "wait"; reason?: string };

const SHELLS = new Set(["zsh", "bash", "fish", "sh", "dash", "ksh"]);
/** 300 s in steps of 0.1 s. */
const MAX_WAIT_STEPS = 3000;

const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

export function restartPlan(i: RestartInput): RestartPlan {
  if (!i.pane) return { action: "skip", reason: "not in tmux" };
  const pi = i.sessionFile ? `pi --session ${quote(i.sessionFile)}` : "pi";
  const pane = quote(i.pane);
  const wait =
    `n=0; while kill -0 ${i.pid} 2>/dev/null && [ $n -lt ${MAX_WAIT_STEPS} ]; do sleep 0.1; n=$((n+1)); done; ` +
    `if kill -0 ${i.pid} 2>/dev/null; then exit 1; fi; `;

  const name = basename(i.parent);
  if (SHELLS.has(name.replace(/^-/, ""))) {
    return { action: "restart", setup: [], helper: `${wait}tmux send-keys -t ${pane} ${quote(` ${pi}`)} Enter` };
  }
  if (name.startsWith("tmux")) {
    return {
      action: "restart",
      setup: [["tmux", "set", "-p", "-t", i.pane, "remain-on-exit", "on"]],
      helper:
        `${wait}tmux respawn-pane -t ${pane} -c ${quote(i.cwd)} ${quote(pi)}; ` +
        `tmux set -p -u -t ${pane} remain-on-exit`,
    };
  }
  return { action: "skip", reason: `parent ${i.parent}` };
}

/** Name of process <pid>: /proc on Linux, ps on macOS (no /proc). "unknown" if both fail. */
export function parentComm(pid: number): string {
  try { return readFileSync(`/proc/${pid}/comm`, "utf8").trim(); } catch {}
  try {
    return execFileSync("ps", ["-o", "comm=", "-p", String(pid)], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || "unknown";
  } catch { return "unknown"; }
}

export function encodeLogLine(e: LogEntry): string {
  return JSON.stringify(e) + "\n";
}

export function parseLog(text: string): LogEntry[] {
  const out: LogEntry[] = [];
  for (const line of text.split("\n")) {
    try {
      const v = JSON.parse(line);
      if (v && typeof v.pid === "number" && ["restart", "skip", "wait"].includes(v.action)) out.push(v);
    } catch {}
  }
  return out;
}

export function summarize(entries: LogEntry[]): string {
  const last = new Map<number, LogEntry>();
  for (const e of entries) last.set(e.pid, e);
  const all = [...last.values()];
  if (all.length === 0) return "no pi answered";
  const count = (a: LogEntry["action"]) => all.filter((e) => e.action === a);
  const skipped = count("skip");
  const parts: string[] = [];
  if (count("restart").length) parts.push(`${count("restart").length} restarted`);
  if (count("wait").length) parts.push(`${count("wait").length} waiting (busy)`);
  if (skipped.length) {
    const why = skipped.map((e) => `${e.pane ?? `pid ${e.pid}`}: ${e.reason}`).join(", ");
    parts.push(`${skipped.length} skipped (${why})`);
  }
  return parts.join(", ");
}
