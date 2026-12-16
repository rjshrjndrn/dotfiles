/**
 * Reload-all Extension
 *
 * /reload-all reloads every interactive pi on this machine.
 *
 *   /reload-all (tab A) ──▶ write {pid, ts} to <dir>/reload.signal ──▶ reload A
 *   other tabs: fs.watch(<dir>) ──▶ decide()
 *       idle ──▶ "/reload-self" dispatched as a command ──▶ ctx.reload()
 *       busy ──▶ wait for agent_settled, then the same
 *
 * Only TUI instances watch; subagents (json) and print runs never reload.
 * <dir> is ~/.pi/agent/run, or PI_RELOAD_ALL_DIR (tests).
 * Rules: reload-all-lib/signal.ts.
 */

import { mkdirSync, readFileSync, renameSync, watch, writeFileSync, type FSWatcher } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { decide, encodeSignal, parseSignal } from "../reload-all-lib/signal.ts";

const FILE = "reload.signal";
const RELOAD_SELF: [string, { expandPromptTemplates: true }] = ["/reload-self", { expandPromptTemplates: true }];

export default function (pi: ExtensionAPI) {
  const dir = () => process.env.PI_RELOAD_ALL_DIR ?? join(homedir(), ".pi", "agent", "run");
  const read = () => {
    try { return parseSignal(readFileSync(join(dir(), FILE), "utf8")); } catch { return null; }
  };
  let watcher: FSWatcher | undefined;
  let lastSeenTs = 0;
  let deferred = false;

  pi.registerCommand("reload-all", {
    description: "Reload all interactive pi instances on this machine",
    handler: async (_args, ctx) => {
      mkdirSync(dir(), { recursive: true });
      const ts = Date.now();
      const tmp = join(dir(), `.${FILE}.${process.pid}.tmp`);
      writeFileSync(tmp, encodeSignal({ pid: process.pid, ts, kind: "reload" }));
      renameSync(tmp, join(dir(), FILE));
      await ctx.reload();
    },
  });

  pi.registerCommand("reload-self", {
    description: "Reload this pi instance (used by /reload-all)",
    handler: async (_args, ctx) => {
      await ctx.reload();
    },
  });

  pi.on("session_start", (_e, ctx) => {
    if (ctx.mode !== "tui") return;
    mkdirSync(dir(), { recursive: true });
    lastSeenTs = read()?.ts ?? 0;
    watcher = watch(dir(), (_ev, name) => {
      if (name && name !== FILE) return;
      const sig = read();
      const d = decide(sig, { pid: process.pid, lastSeenTs, mode: ctx.mode, idle: ctx.isIdle() });
      if (d === "ignore" || !sig) return;
      lastSeenTs = sig.ts;
      if (d === "reload-now") pi.sendUserMessage(...RELOAD_SELF);
      else deferred = true;
    });
  });

  pi.on("agent_settled", () => {
    if (!deferred) return;
    deferred = false;
    pi.sendUserMessage(...RELOAD_SELF);
  });

  pi.on("session_shutdown", () => {
    watcher?.close();
    watcher = undefined;
  });
}
