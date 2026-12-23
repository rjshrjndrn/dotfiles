/**
 * /task-log [OR-id] [note]: log the current task in today's vimwiki diary.
 *
 *   id (arg or newest EFF) ──▶ current model writes the block (no turn)
 *   ──▶ re-read diary, replace or append ──▶ git commit that file ──▶ one line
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

const TYPE = "task-log";
const WIKI = process.env.TASK_LOG_WIKI || join(homedir(), "vimwiki"); // env: live tests use a temp repo
const MAX_CHARS = 120_000;

const read = (p: string) => (existsSync(p) ? readFileSync(p, "utf8") : null);

export function registerTaskLog(pi: ExtensionAPI) {
  pi.registerEntryRenderer<Activity>(TYPE, (entry, _o, theme) => ({
    render: (width: number) => [formatLine(entry.data!, theme, " ", width, { truncateToWidth, visibleWidth })],
    invalidate() {},
  }));

  pi.registerCommand(TYPE, {
    handler: async (args, ctx) => {
      const t0 = Date.now();
      const show = (label: string, error?: string) =>
        pi.appendEntry<Activity>(TYPE, {
          tool: error ? TYPE : "Logged task",
          label,
          time: t0,
          status: error ? "error" : "ok",
          durationMs: Date.now() - t0,
          error,
        });
      try {
        const { resolveTaskId } = await import("./id.ts");
        const { assistantTexts, conversationText, buildPrompt } = await import("./prompt.ts");
        const { cleanBlock, upsertBlock } = await import("./diary.ts");

        const branch = ctx.sessionManager.getBranch() as any[];
        const task = resolveTaskId(args ?? "", assistantTexts(branch));
        if (!task.ok) return show("", task.error);

        const model = ctx.model;
        if (!model) return show(task.id, "no model");
        const date = new Date().toLocaleDateString("sv-SE"); // YYYY-MM-DD, local
        const rel = `diary/${date}.md`;
        const file = join(WIKI, rel);

        const prompt = buildPrompt({ ...task, diary: read(file) ?? "", conversation: conversationText(branch, MAX_CHARS) });
        const reply = await ctx.modelRegistry.complete(
          model,
          { messages: [{ role: "user", content: [{ type: "text", text: prompt }], timestamp: Date.now() }] },
          { cacheRetention: "none", sessionId: uuidv7() } as any,
        );
        if (reply.stopReason === "error" || reply.stopReason === "aborted") return show(task.id, reply.errorMessage ?? "model error");
        const text = reply.content.filter((c: any) => c.type === "text").map((c: any) => c.text).join("\n");
        const block = cleanBlock(text, task.id);
        if (!block.ok) return show(task.id, block.error);

        mkdirSync(join(WIKI, "diary"), { recursive: true });
        writeFileSync(file, upsertBlock(read(file), task.id, block.block)); // re-read: other sessions write here

        const add = await pi.exec("git", ["-C", WIKI, "add", "--", rel]);
        if (add.code !== 0) return show(task.id, `git add: ${add.stderr.trim()}`);
        const commit = await pi.exec("git", ["-C", WIKI, "commit", "-q", "-m", date, "--", rel]);
        if (commit.code !== 0) return show(task.id, `git commit: ${(commit.stdout + commit.stderr).trim()}`);
        show(task.id);
      } catch (e) {
        show("", e instanceof Error ? e.message : String(e));
      }
    },
  });
}
