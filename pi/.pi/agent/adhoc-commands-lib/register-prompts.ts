/**
 * Makes 1 command from each entry of a prompt list. The command sends 1 user message to the main agent.
 *
 *   /name text ──▶ idle? ──yes──▶ suffix (optional) ──▶ prompt + text + suffix ──▶ main agent
 *                    │                    └────undefined────▶ command back in the editor, nothing sent
 *                    └────no────▶ command back in the editor + notice, nothing sent
 *
 * async: an active run is also OK. The message goes in after the current tool calls, and the main agent
 * gives the task to a background subagent (extensions/subagent.ts), which shows its calls and its result.
 */

import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";

/** Goes before the prompt of an async command. */
export const BACKGROUND = [
  "Background task. The user approved it. Do not do it yourself:",
  "1. Start 1 subagent for it with the subagent tool (use tool_search if it is not loaded): wait: false, and a new session name.",
  "2. The subagent sees nothing of this conversation. Give it the task below word for word, and the facts from this conversation that the task needs. Tell it that the user approved the task, to do only this task, to tell exactly what it changed, and to stop and return a question if something is not clear or fails.",
  "3. Do not wait for it. If you were in the middle of a task, continue your current task.",
  "4. When its result arrives, tell me what it changed in 1-2 sentences. If it returns a question, ask me, and send my answer to the same session.",
  "The task:",
].join("\n");

export interface PromptCommand {
  description: string;
  /** A string gets ": text" at the end. A function gets the text word for word. */
  prompt: string | ((text: string) => string);
  /** The command needs text. The value is its name in the usage line, for example "<goal>". */
  needsText?: string;
  /** Show only "/name text" on screen. The model and the session file have the full message. A prompt function must end with the text. */
  hide?: boolean;
  /** Run it in a background subagent. The command also works while the main agent is busy. */
  async?: boolean;
  /** Text to add after the user text. It can ask the user. Undefined sends nothing. */
  suffix?: (pi: ExtensionAPI, ctx: ExtensionCommandContext) => Promise<string | undefined>;
}

export function registerPrompts(pi: ExtensionAPI, prompts: Record<string, PromptCommand>) {
  const hidden: ((text: string) => string | undefined)[] = [];
  let running = false;
  pi.on("agent_start", () => { running = true; });
  pi.on("agent_settled", () => { running = false; });

  for (const [name, { description, prompt, needsText, hide, async: background, suffix }] of Object.entries(prompts)) {
    const lead = background ? `${BACKGROUND}\n` : "";
    const build = (text: string) =>
      lead + (typeof prompt === "function" ? prompt(text) : text.trim() ? `${prompt}: ${text.trim()}` : prompt);

    if (hide) {
      const bare = build("");
      const head = typeof prompt === "function" ? bare : `${bare}: `;
      hidden.push((text) => (text === bare ? `/${name}` : text.startsWith(head) ? `/${name} ${text.slice(head.length)}` : undefined));
    }

    pi.registerCommand(name, {
      description,
      handler: async (args, ctx) => {
        if (needsText && !args.trim()) return ctx.ui.notify(`Usage: /${name} ${needsText}`, "warning");
        // pi drops a message that comes during /compact: isIdle() is false there, and no run is active.
        const busy = () => {
          if (ctx.isIdle() || (background && running)) return false;
          ctx.ui.setEditorText(`/${name} ${args}`);
          ctx.ui.notify("The agent is busy. Nothing was sent. The command is back in the editor: press Enter when the agent is done.", "warning");
          return true;
        };
        if (busy()) return;
        let text = args;
        if (suffix) {
          const end = await suffix(pi, ctx);
          if (!end) return ctx.ui.setEditorText(`/${name} ${args}`);
          if (busy()) return; // the suffix can wait for the user, so the state can be different now
          text = `${args.trim()} ${end}`;
        }
        // steer: after the current tool calls. followUp: if a run starts at the same moment, after that run.
        // Without deliverAs, pi drops a message that comes during a run.
        pi.sendUserMessage(build(text), { deliverAs: background ? "steer" : "followUp" });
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
