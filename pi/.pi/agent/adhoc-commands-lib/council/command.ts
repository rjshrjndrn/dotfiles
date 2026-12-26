/**
 * /council <goal>: the main agent becomes the relay of a council of subagents.
 *
 *   goal ──▶ idle? ──yes──▶ 1 user message (instructions + goal) ──▶ main agent
 *              └────no────▶ command back in the editor + notice, nothing sent
 *
 * The screen shows only "/council <goal>". The model and the session file have the full message.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { buildCouncilMessage } from "./prompt.ts";

const HEAD = buildCouncilMessage("");

export function registerCouncil(pi: ExtensionAPI) {
  pi.registerMarkdownTransformer((text) => (text.startsWith(HEAD) ? `/council ${text.slice(HEAD.length)}` : text), { messageTypes: ["user"] });

  pi.registerCommand("council", {
    description: "Reach a goal with a council of subagents (PM, workers, critic, documenter): /council <goal>",
    handler: async (args, ctx) => {
      if (!args.trim()) return ctx.ui.notify("Usage: /council <goal>", "warning");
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
