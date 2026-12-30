/** /clockify [text]: ask the main agent to clock time in Clockify. It uses the clockify-mcp server. */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const PROMPT = "clock time in clockify";

export function registerClockify(pi: ExtensionAPI) {
  pi.registerCommand("clockify", {
    description: "Clock time in Clockify: /clockify [text], for example /clockify 5h in ops",
    handler: async (args, ctx) => {
      // No queue: pi drops a message that comes during /compact, and isIdle() is false there too.
      if (!ctx.isIdle()) {
        ctx.ui.setEditorText(`/clockify ${args}`);
        return ctx.ui.notify("The agent is busy. Nothing was sent. The command is back in the editor: press Enter when the agent is done.", "warning");
      }
      const text = args.trim();
      // followUp: if a run starts at the same moment, pi queues the message. Without it, pi drops the message.
      pi.sendUserMessage(text ? `${PROMPT}: ${text}` : PROMPT, { deliverAs: "followUp" });
    },
  });
}
