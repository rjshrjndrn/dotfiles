/**
 * Small user commands with no LLM tool. Each one lives in ../adhoc-commands-lib/<name>/.
 *
 *   /task-log [OR-id] [note]  log the current task in today's vimwiki diary
 *   /handover [focus]         write a session summary to /tmp for a new session
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerHandover } from "../adhoc-commands-lib/handover/command.ts";
import { registerTaskLog } from "../adhoc-commands-lib/task-log/command.ts";

export default function (pi: ExtensionAPI) {
  registerTaskLog(pi);
  registerHandover(pi);
}
