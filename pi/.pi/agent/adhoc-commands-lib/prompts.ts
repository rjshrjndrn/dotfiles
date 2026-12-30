/** Prompt commands. To add one, add an entry here: the key is the command name. Then run /reload. */

import { buildCouncilMessage } from "./council/prompt.ts";
import type { PromptCommand } from "./register-prompts.ts";

export const PROMPTS: Record<string, PromptCommand> = {
  clockify: {
    description: "Clock time in Clockify: /clockify [text], for example /clockify 5h in ops",
    prompt: "clock time in clockify",
    hide: true,
  },
  council: {
    description: "Reach a goal with a council of subagents (PM, workers, critic, documenter): /council <goal>",
    prompt: buildCouncilMessage,
    needsText: "<goal>",
    hide: true,
  },
};
