/**
 * /task-log [OR-id] [note]: log the current task in today's vimwiki diary.
 *
 *   "… Logging task" ──▶ id (arg or newest EFF) ──▶ current model writes the block (no turn)
 *   ──▶ re-read diary, replace or append ──▶ git commit that file ──▶ the same line: ✓ or ✗
 *
 * Entries are append only: a run writes a start entry (live line) and an end entry (line after reload).
 *
 * Command only: no LLM tool. The line is a custom entry, not in LLM context.
 * Pure logic (id, prompt, diary) is unit-tested and loads on first use.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { uuidv7 } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { type Activity, formatLine } from "../../omp-lib/line.ts";
import { type LogData, view } from "./view.ts";

const TYPE = "task-log";
const WIKI = process.env.TASK_LOG_WIKI || join(homedir(), "vimwiki"); // env: live tests use a temp repo
const MAX_CHARS = 120_000;

const read = (p: string) => (existsSync(p) ? readFileSync(p, "utf8") : null);

export function registerTaskLog(pi: ExtensionAPI) {
  const live = new Map<string, Activity>(); // run -> state; this process only
  pi.registerEntryRenderer<LogData>(TYPE, (entry, _o, theme) => {
    if (!view(entry.data!, live)) return undefined;
    return {
      render: (width: number) => [formatLine(view(entry.data!, live)!, theme, " ", width, { truncateToWidth, visibleWidth })],
      invalidate() {},
    };
  });

  pi.registerCommand(TYPE, {
    handler: async (args, ctx) => {
      const t0 = Date.now();
      const run = uuidv7();
      live.set(run, { tool: "Logging task", label: "", time: t0, status: "pending" });
      pi.appendEntry<LogData>(TYPE, { run, phase: "start", ...live.get(run)! });
      const show = (label: string, error?: string) => {
        const done: Activity = {
          tool: error ? TYPE : "Logged task",
          label,
          time: t0,
          status: error ? "error" : "ok",
          durationMs: Date.now() - t0,
          error,
        };
        live.set(run, done); // the start line now shows the result
        pi.appendEntry<LogData>(TYPE, { run, phase: "end", ...done });
      };
      try {
        const { parseArgs } = await import("./id.ts");
        const { conversationText, buildPrompt, entriesSince } = await import("./prompt.ts");
        const { applyBlocks, parseBlocks } = await import("./diary.ts");

        const branch = entriesSince(ctx.sessionManager.getBranch() as any[], new Date().setHours(0, 0, 0, 0)); // today only
        const task = parseArgs(args ?? "");
        const model = ctx.model;
        if (!model) return show("", "no model");
        const date = new Date().toLocaleDateString("sv-SE"); // YYYY-MM-DD, local
        const rel = `diary/${date}.md`;
        const file = join(WIKI, rel);

        const prompt = buildPrompt({ ...task, diary: read(file) ?? "", conversation: conversationText(branch, MAX_CHARS) });
        const reply = await ctx.modelRegistry.complete(
          model,
          { messages: [{ role: "user", content: [{ type: "text", text: prompt }], timestamp: Date.now() }] },
          { cacheRetention: "none", sessionId: uuidv7() } as any,
        );
        if (reply.stopReason === "error" || reply.stopReason === "aborted") return show("", reply.errorMessage ?? "model error");
        const text = reply.content.filter((c: any) => c.type === "text").map((c: any) => c.text).join("\n");

        const now = read(file); // re-read: other sessions write here during the call
        const r = applyBlocks(now, parseBlocks(text));
        if (!r.added.length && !r.updated.length) return show("nothing new");
        mkdirSync(join(WIKI, "diary"), { recursive: true });
        writeFileSync(file, r.content);

        const label = [...r.added.map((k) => `+${k}`), ...r.updated.map((k) => `~${k}`)].join(" ");
        const add = await pi.exec("git", ["-C", WIKI, "add", "--", rel]);
        if (add.code !== 0) return show(label, `git add: ${add.stderr.trim()}`);
        const commit = await pi.exec("git", ["-C", WIKI, "commit", "-q", "-m", date, "--", rel]);
        if (commit.code !== 0) return show(label, `git commit: ${(commit.stdout + commit.stderr).trim()}`);
        show(label);
      } catch (e) {
        show("", e instanceof Error ? e.message : String(e));
      }
    },
  });
}
