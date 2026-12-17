/**
 * Reload-all Extension
 *
 * /reload-all reloads every interactive pi on this machine.
 * /restart-all quits every interactive pi and starts it again on the same
 * session in the same tmux pane (a /reload keeps patches from the first load).
 *
 *   /reload-all  (tab A) ──▶ write {pid, ts, kind} to <dir>/reload.signal ──▶ reload A
 *   /restart-all (tab A) ──▶ clear <dir>/restart.log, write the signal ──▶ restart A
 *   other tabs: fs.watch(<dir>) ──▶ decide()
 *       idle ──▶ "/reload-self" or "/restart-self" dispatched as a command
 *       busy ──▶ wait for agent_settled, then the same (restart wins over reload)
 *
 *   /restart-self ──▶ busy ──▶ log wait, run it again after agent_settled
 *                 ──▶ idle ──▶ restartPlan() ──▶ log 1 line ──▶ detached helper ──▶ ctx.shutdown()
 *       helper: wait for the exit ──▶ "pi --session <file>" in the same pane
 *   restarted tab A ──▶ 3 s later: notify the summary of restart.log
 *
 * Only TUI instances watch; subagents (json) and print runs never react.
 * <dir> is ~/.pi/agent/run, or PI_RELOAD_ALL_DIR (tests).
 * Rules: reload-all-lib/signal.ts, reload-all-lib/restart.ts.
 */

import { execFileSync, spawn } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  watch,
  writeFileSync,
  type FSWatcher,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { encodeLogLine, parentComm, parseLog, restartPlan, summarize } from "../reload-all-lib/restart.ts";
import { decide, encodeSignal, parseSignal, type Kind } from "../reload-all-lib/signal.ts";

const FILE = "reload.signal";
const LOG = "restart.log";
const REPORT_DELAY_MS = 3000;
/** A restarted sender reports only for a signal younger than this. */
const REPORT_MAX_AGE_MS = 60_000;
const SELF_COMMAND: Record<Kind, [string, { expandPromptTemplates: true }]> = {
  reload: ["/reload-self", { expandPromptTemplates: true }],
  restart: ["/restart-self", { expandPromptTemplates: true }],
};

export default function (pi: ExtensionAPI) {
  const dir = () => process.env.PI_RELOAD_ALL_DIR ?? join(homedir(), ".pi", "agent", "run");
  const read = () => {
    try { return parseSignal(readFileSync(join(dir(), FILE), "utf8")); } catch { return null; }
  };
  const log = (entry: Parameters<typeof encodeLogLine>[0]) => {
    mkdirSync(dir(), { recursive: true });
    appendFileSync(join(dir(), LOG), encodeLogLine(entry));
  };
  const report = (ctx: ExtensionContext) => {
    let text = "";
    try { text = readFileSync(join(dir(), LOG), "utf8"); } catch {}
    ctx.ui.notify(`restart-all: ${summarize(parseLog(text))}`, "info");
  };
  const sendSignal = (kind: Kind, from?: string) => {
    mkdirSync(dir(), { recursive: true });
    const tmp = join(dir(), `.${FILE}.${process.pid}.tmp`);
    writeFileSync(tmp, encodeSignal({ pid: process.pid, ts: Date.now(), kind, from }));
    renameSync(tmp, join(dir(), FILE));
  };
  let deferred: Kind | undefined;
  /** Starts the helper and shuts down; on a skip, warns and keeps running. Returns true on a restart. */
  const restartSelf = (ctx: ExtensionContext): boolean => {
    // A busy pi does not exit on shutdown(), so the helper could time out and leave the pane dead.
    if (!ctx.isIdle()) {
      if (deferred !== "restart") log({ pid: process.pid, pane: process.env.TMUX_PANE, action: "wait" });
      deferred = "restart";
      ctx.ui.notify("restart after the agent run", "info");
      return false;
    }
    const file = ctx.sessionManager.getSessionFile();
    const pane = process.env.TMUX_PANE;
    const plan = restartPlan({
      pid: process.pid,
      sessionFile: file && existsSync(file) ? file : undefined,
      pane,
      parent: parentComm(process.ppid),
      cwd: ctx.cwd,
    });
    if (plan.action === "skip") {
      log({ pid: process.pid, pane, action: "skip", reason: plan.reason });
      ctx.ui.notify(`restart skipped: ${plan.reason}`, "warning");
      return false;
    }
    log({ pid: process.pid, pane, action: "restart" });
    for (const [cmd, ...args] of plan.setup) execFileSync(cmd, args, { stdio: "ignore" });
    spawn("sh", ["-c", plan.helper], { detached: true, stdio: "ignore" }).unref();
    ctx.shutdown();
    return true;
  };

  let watcher: FSWatcher | undefined;
  let reportTimer: ReturnType<typeof setTimeout> | undefined;
  let lastSeenTs = 0;

  pi.registerCommand("reload-all", {
    description: "Reload all interactive pi instances on this machine",
    handler: async (_args, ctx) => {
      sendSignal("reload");
      await ctx.reload();
    },
  });

  pi.registerCommand("reload-self", {
    description: "Reload this pi instance (used by /reload-all)",
    handler: async (_args, ctx) => {
      await ctx.reload();
    },
  });

  pi.registerCommand("restart-all", {
    description: "Restart all interactive pi instances on their sessions (tmux only)",
    handler: async (_args, ctx: ExtensionCommandContext) => {
      mkdirSync(dir(), { recursive: true });
      writeFileSync(join(dir(), LOG), "");
      sendSignal("restart", ctx.sessionManager.getSessionFile());
      if (!restartSelf(ctx)) reportTimer = setTimeout(() => report(ctx), REPORT_DELAY_MS);
    },
  });

  pi.registerCommand("restart-self", {
    description: "Quit pi and start it again on this session (tmux only)",
    handler: async (_args, ctx) => {
      restartSelf(ctx);
    },
  });

  pi.on("session_start", (_e, ctx) => {
    if (ctx.mode !== "tui") return;
    mkdirSync(dir(), { recursive: true });
    const current = read();
    lastSeenTs = current?.ts ?? 0;
    const file = ctx.sessionManager.getSessionFile();
    if (
      current?.kind === "restart" &&
      file !== undefined &&
      current.from === file &&
      current.pid !== process.pid &&
      Date.now() - current.ts < REPORT_MAX_AGE_MS
    ) {
      reportTimer = setTimeout(() => report(ctx), REPORT_DELAY_MS);
    }
    watcher = watch(dir(), (_ev, name) => {
      if (name && name !== FILE) return;
      const sig = read();
      const d = decide(sig, { pid: process.pid, lastSeenTs, mode: ctx.mode, idle: ctx.isIdle() });
      if (d === "ignore" || !sig) return;
      lastSeenTs = sig.ts;
      if (d === "reload-now") return pi.sendUserMessage(...SELF_COMMAND[sig.kind]);
      if (sig.kind === "restart" && deferred !== "restart") log({ pid: process.pid, pane: process.env.TMUX_PANE, action: "wait" });
      if (deferred !== "restart") deferred = sig.kind;
    });
  });

  pi.on("agent_settled", () => {
    if (!deferred) return;
    const kind = deferred;
    deferred = undefined;
    pi.sendUserMessage(...SELF_COMMAND[kind]);
  });

  pi.on("session_shutdown", () => {
    watcher?.close();
    watcher = undefined;
    clearTimeout(reportTimer);
    reportTimer = undefined;
  });
}
