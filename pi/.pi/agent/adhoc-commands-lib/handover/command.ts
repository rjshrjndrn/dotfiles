/**
 * /handover [focus]: the current model sums up the session into /tmp/pi-handover-<name>-<rand>.md.
 *
 *   branch (+ newest compaction summary) ──▶ model, no turn ──▶ NAME line + body ──▶ write "wx" ──▶ notify path
 *
 * Start the next session with: pi @<path>
 */

import { writeFileSync } from "node:fs";
import { uuidv7 } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const MAX_CHARS = 120_000;

export function registerHandover(pi: ExtensionAPI) {
  pi.registerCommand("handover", {
    description: "Write a session summary to /tmp for a new session: /handover [focus]",
    handler: async (args, ctx) => {
      try {
        const { buildHandoverPrompt, handoverInput, handoverPath, parseHandover } = await import("./prompt.ts");
        const model = ctx.model;
        if (!model) return ctx.ui.notify("handover: no model", "error");
        const conversation = handoverInput(ctx.sessionManager.getBranch() as any[], MAX_CHARS);
        if (!conversation) return ctx.ui.notify("handover: empty session", "error");

        ctx.ui.notify("Writing handover…", "info");
        const prompt = buildHandoverPrompt({ focus: (args ?? "").trim(), conversation });
        const reply = await ctx.modelRegistry.complete(
          model,
          { messages: [{ role: "user", content: [{ type: "text", text: prompt }], timestamp: Date.now() }] },
          { cacheRetention: "none", sessionId: uuidv7() } as any,
        );
        if (reply.stopReason === "error" || reply.stopReason === "aborted")
          return ctx.ui.notify(`handover: ${reply.errorMessage ?? "model error"}`, "error");
        const text = reply.content.filter((c: any) => c.type === "text").map((c: any) => c.text).join("\n");

        const { name, body } = parseHandover(text);
        const path = handoverPath(name, uuidv7().slice(-8)); // uuidv7 tail is random
        writeFileSync(path, body + "\n", { flag: "wx" }); // never overwrite
        ctx.ui.notify(`Handover: ${path}`, "info");
      } catch (e) {
        ctx.ui.notify(`handover: ${e instanceof Error ? e.message : String(e)}`, "error");
      }
    },
  });
}
