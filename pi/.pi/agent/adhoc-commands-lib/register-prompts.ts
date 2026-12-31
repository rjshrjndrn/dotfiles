/**
 * Makes 1 command from each entry of a prompt list. The command sends 1 user message to the main agent.
 *
 *   /name text ──▶ idle? ──yes──▶ ask? (optional) ──answer──▶ prompt + text + answer ──▶ main agent
 *                    │                    └────no answer────▶ command back in the editor, nothing sent
 *                    └────no────▶ command back in the editor + notice, nothing sent
 */

import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";

export interface PromptCommand {
  description: string;
  /** A string gets ": text" at the end. A function gets the text word for word. */
  prompt: string | ((text: string) => string);
  /** The command needs text. The value is its name in the usage line, for example "<goal>". */
  needsText?: string;
  /** Show only "/name text" on screen. The model and the session file have the full message. A prompt function must end with the text. */
  hide?: boolean;
  /** Ask the user something first. The answer goes after the text. Undefined sends nothing. */
  ask?: (pi: ExtensionAPI, ctx: ExtensionCommandContext) => Promise<string | undefined>;
}

export function registerPrompts(pi: ExtensionAPI, prompts: Record<string, PromptCommand>) {
  const hidden: ((text: string) => string | undefined)[] = [];

  for (const [name, { description, prompt, needsText, hide, ask }] of Object.entries(prompts)) {
    const build = typeof prompt === "function" ? prompt : (text: string) => (text.trim() ? `${prompt}: ${text.trim()}` : prompt);

    if (hide) {
      const head = typeof prompt === "function" ? build("") : `${prompt}: `;
      hidden.push((text) => (text === prompt ? `/${name}` : text.startsWith(head) ? `/${name} ${text.slice(head.length)}` : undefined));
    }

    pi.registerCommand(name, {
      description,
      handler: async (args, ctx) => {
        if (needsText && !args.trim()) return ctx.ui.notify(`Usage: /${name} ${needsText}`, "warning");
        // No queue: pi drops a message that comes during /compact, and isIdle() is false there too.
        if (!ctx.isIdle()) {
          ctx.ui.setEditorText(`/${name} ${args}`);
          return ctx.ui.notify("The agent is busy. Nothing was sent. The command is back in the editor: press Enter when the agent is done.", "warning");
        }
        let text = args;
        if (ask) {
          const answer = await ask(pi, ctx);
          if (!answer) return ctx.ui.setEditorText(`/${name} ${args}`);
          text = `${args.trim()} ${answer}`;
        }
        // followUp: if a run starts at the same moment, pi queues the message. Without it, pi drops the message.
        pi.sendUserMessage(build(text), { deliverAs: "followUp" });
      },
    });
  }

  // 1 transformer for all: pi keeps only the last one that an extension registers.
  if (hidden.length) {
    pi.registerMarkdownTransformer(
      (text) => {
        for (const show of hidden) {
          const short = show(text);
          if (short !== undefined) return short;
        }
        return text;
      },
      { messageTypes: ["user"] },
    );
  }
}
