/**
 * tmux-attention Extension
 *
 * Tells tmux what this pi does, so you can find the pi that waits for you.
 *
 *   session_start   ──▶ start   (idle, or keeps an unseen done)
 *   agent_start     ──▶ running
 *   ui_prompt_start ──▶ prompt <title>        (waiting)
 *   ui_prompt_end   ──▶ running or idle
 *   agent_settled   ──▶ done                  (waiting)
 *   session_shutdown──▶ exit    (no state, or keeps an unseen done)
 *
 * start and exit keep done, so a restart or /reload does not drop a pi
 * that waits for you (model: tmux/model/PiAttention.tla, NoLostDone).
 *
 * Each state goes to `pi-tmux.sh state $TMUX_PANE <state> [title]`, one call
 * at a time, so the last state always wins. The script keeps the state, the
 * status-line count and the desktop notification (tmux/.config/tmux/pi-tmux.sh).
 *
 * /tag <name> sets the task tag of this pane's window: the pi picker
 * (prefix T) groups by tag. /tag with no name removes it.
 *
 * Only TUI instances report: a subagent or print run inherits the parent's
 * TMUX_PANE and must not overwrite its state.
 * PI_TMUX_BIN overrides the script path (tests).
 */

import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

export default function (pi: ExtensionAPI) {
  let queue: Promise<void> = Promise.resolve();
  let running = false;

  // One script call at a time, in order.
  const call = (args: string[]): Promise<void> => {
    const bin = process.env.PI_TMUX_BIN ?? join(homedir(), ".config", "tmux", "pi-tmux.sh");
    queue = queue.then(
      () => new Promise<void>((resolve) => { execFile(bin, args, { timeout: 5000 }, () => resolve()); }),
    );
    return queue;
  };

  const send = (ctx: ExtensionContext, state: string, title?: string): Promise<void> => {
    const pane = process.env.TMUX_PANE;
    if (!pane || ctx.mode !== "tui") return queue;
    return call(["state", pane, state, ...(title ? [title] : [])]);
  };

  pi.registerCommand("tag", {
    description: "Set the task tag of this tmux window (no name: remove it)",
    handler: async (args, ctx) => {
      const pane = process.env.TMUX_PANE;
      if (!pane) { ctx.ui.notify("not in tmux: no tag", "warning"); return; }
      const name = args.trim();
      await call(["tag", pane, ...(name ? [name] : [])]);
      ctx.ui.notify(name ? `tmux tag: ${name}` : "tmux tag removed", "info");
    },
  });

  pi.on("session_start", async (_e, ctx) => { void send(ctx, "start"); });
  pi.on("agent_start", async (_e, ctx) => { running = true; void send(ctx, "running"); });
  pi.on("ui_prompt_start", async (e, ctx) => { void send(ctx, "prompt", e.title || e.kind); });
  pi.on("ui_prompt_end", async (_e, ctx) => { void send(ctx, running ? "running" : "idle"); });
  pi.on("agent_settled", async (_e, ctx) => { running = false; void send(ctx, "done"); });
  pi.on("session_shutdown", async (_e, ctx) => { running = false; await send(ctx, "exit"); });
}
