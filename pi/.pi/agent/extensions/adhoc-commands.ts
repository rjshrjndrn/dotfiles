/**
 * Small user commands with no LLM tool.
 *
 * Only a prompt: add an entry to ../adhoc-commands-lib/prompts.ts (/clockify, /council, /gh-project).
 * Own code: ../adhoc-commands-lib/<name>/
 *   /task-log [OR-id] [note]  log the current task in today's vimwiki diary
 *   /handover [focus]         write a session summary to /tmp for a new session
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerHandover } from "../adhoc-commands-lib/handover/command.ts";
import { PROMPTS } from "../adhoc-commands-lib/prompts.ts";
import { registerPrompts } from "../adhoc-commands-lib/register-prompts.ts";
import { registerTaskLog } from "../adhoc-commands-lib/task-log/command.ts";

export default function (pi: ExtensionAPI) {
  registerTaskLog(pi);
  registerHandover(pi);
  registerPrompts(pi, PROMPTS);
}
