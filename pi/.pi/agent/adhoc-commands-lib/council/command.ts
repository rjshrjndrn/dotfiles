/**
 * /council <goal>: the main agent becomes the relay of a council of subagents.
 *
 *   goal ──▶ idle? ──yes──▶ 1 user message (instructions + goal) ──▶ main agent
 *              └────no────▶ command back in the editor + notice, nothing sent
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export function registerCouncil(pi: ExtensionAPI) {
  pi.registerCommand("council", {
    description: "Reach a goal with a council of subagents (PM, workers, critic): /council <goal>",
    handler: async (args, ctx) => {
      if (!args.trim()) return ctx.ui.notify("Usage: /council <goal>", "warning");
      const { buildCouncilMessage } = await import("./prompt.ts");
      // No queue: pi drops a message that comes during /compact, and isIdle() is false there too.
      if (!ctx.isIdle()) {
        ctx.ui.setEditorText(`/council ${args}`);
        return ctx.ui.notify("The agent is busy. Nothing was sent. The command is back in the editor: press Enter when the agent is done.", "warning");
      }
      // followUp: if a run starts at the same moment, pi queues the message. Without it, pi drops the message.
      pi.sendUserMessage(buildCouncilMessage(args), { deliverAs: "followUp" });
    },
  });
}
