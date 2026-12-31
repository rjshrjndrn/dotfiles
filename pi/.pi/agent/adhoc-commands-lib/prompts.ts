/** Prompt commands. To add one, add an entry here: the key is the command name. Then run /reload. */

import { buildCouncilMessage } from "./council/prompt.ts";
import { ghAccount } from "./gh-project/account.ts";
import type { PromptCommand } from "./register-prompts.ts";

export const PROMPTS: Record<string, PromptCommand> = {
  clockify: {
    description: "Clock time in Clockify: /clockify [text], for example /clockify 5h in ops",
    prompt: "clock time in clockify, include proper tag as well",
    hide: true,
    async: true,
  },
  council: {
    description: "Reach a goal with a council of subagents (PM, workers, critic, documenter): /council <goal>",
    prompt: buildCouncilMessage,
    needsText: "<goal>",
    hide: true,
  },
  "gh-project": {
    description: "Add or move a GitHub Project task: /gh-project <task>, for example /gh-project move fix login to Done",
    prompt: [
      "Add or move a task in a GitHub Project with the gh CLI.",
      "The gh account is at the end of this message. Use only that account, and start each gh call like this:",
      "T=$(gh auth token -u <account>) && GH_TOKEN=$T gh ...",
      "Do not run gh auth switch. If a call fails, stop and tell me. Do not try a different account.",
      "If the project, the task or the status is not clear, ask me.",
      "Task",
    ].join("\n"),
    needsText: "<task>",
    suffix: ghAccount,
    hide: true,
    async: true,
  },
};
