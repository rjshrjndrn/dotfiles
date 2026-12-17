/**
 * Session Switch Extension
 *
 * Lets the agent switch pi to another session (any folder) when the user
 * asks, e.g. "switch to the clickhouse rotation session".
 *
 *   switch_session tool ──▶ resolve id, remember it, end the turn
 *   agent_settled       ──▶ "/switch-to <id>" dispatched as a command
 *   /switch-to          ──▶ confirm ──▶ ctx.switchSession(path)
 *
 * ctx.switchSession is the public API behind /resume's picker
 * (handleResumeSession), so teardown, cwd change, trust and missing-cwd
 * handling are pi's own. Tools can't call it directly, hence the
 * agent_settled hop (same pattern as pi's reload-runtime example).
 *
 * Finding the right session is the agent's job (acm_recall, grep of
 * session files). This only switches.
 */

import { Type } from "typebox";
import { SessionManager, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { resolveSession, describeSession } from "../session-switch-lib/resolve.ts";

const COMMAND = "switch-to";

export default function (pi: ExtensionAPI) {
  let pendingId: string | undefined;

  pi.registerCommand(COMMAND, {
    description: "Switch to a session by id or id prefix (any folder)",
    handler: async (args, ctx) => {
      const sessions = await SessionManager.listAll();
      const r = resolveSession(sessions, args ?? "", ctx.sessionManager.getSessionFile());
      if (!r.ok) {
        ctx.ui.notify(r.error, "error");
        return;
      }
      const ok = await ctx.ui.confirm("Switch session?", describeSession(r.session));
      if (!ok) {
        ctx.ui.notify("Switch cancelled", "info");
        return;
      }
      // Terminal: ctx is stale after this returns.
      await ctx.switchSession(r.session.path);
    },
  });

  pi.registerTool({
    name: "switch_session",
    exposure: "deferred",
    label: "Switch Session",
    description:
      "Switch pi to another session, like /resume. Use when the user asks to switch, go to, " +
      "or resume a session. Find the session id first (acm_recall or the session .jsonl files " +
      "under ~/.pi/agent/sessions/). Accepts a full id or a unique prefix of 4+ chars. " +
      "The user confirms before the switch. The switch happens after this turn ends, " +
      "so make this the last call and tell the user what you're switching to.",
    parameters: Type.Object({
      id: Type.String({ description: "Session id or unique prefix (4+ chars), e.g. 01a23747" }),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const sessions = await SessionManager.listAll();
      const r = resolveSession(sessions, params.id, ctx.sessionManager.getSessionFile());
      if (!r.ok) {
        return { content: [{ type: "text", text: r.error }], details: {}, isError: true };
      }
      pendingId = r.session.id;
      return {
        content: [{ type: "text", text: `Switch requested: ${describeSession(r.session)}. The user confirms after this response.` }],
        details: { id: r.session.id, path: r.session.path },
        terminate: true,
      };
    },
  });

  pi.on("agent_settled", (event) => {
    const id = pendingId;
    pendingId = undefined;
    if (!id || event.aborted) return;
    pi.sendUserMessage(`/${COMMAND} ${id}`, { expandPromptTemplates: true });
  });
}
