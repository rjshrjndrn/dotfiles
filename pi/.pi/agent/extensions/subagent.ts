/**
 * Subagent Extension
 *
 * Lets the main agent hand a task to an ephemeral child pi, e.g.
 * "review the arch with fable". No roles, no session: the main agent
 * writes the full instruction and picks model, tools and cwd.
 *
 *   subagent {task, model?, tools?, cwd?, wait?}
 *        │ spawn pi --mode json -p --no-session
 *        ├─ wait: true  ──▶ await child ──▶ tool result (Esc: move to background)
 *        └─ wait: false ──▶ return id now ──▶ on close: sendMessage(followUp, triggerTurn)
 *   session_shutdown ──▶ kill running children
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { buildArgs, parseOutput, formatResult, Runner, waitOrDetach, type Exit } from "../subagent-lib/run.ts";

const MAX_CHARS = 50_000;

// Same runtime + script as the parent, so the child runs the same pi version.
// Copied from pi's examples/extensions/subagent.
function getPiInvocation(args: string[]): { command: string; args: string[] } {
  const script = process.argv[1];
  const bunVirtual =
    script !== undefined && (script.startsWith("/$bunfs/root/") || /^[A-Za-z]:[\\/]~BUN[\\/]root[\\/]/.test(script));
  if (script && !bunVirtual && fs.existsSync(script)) return { command: process.execPath, args: [script, ...args] };
  if (!/^(node|bun)(\.exe)?$/.test(path.basename(process.execPath).toLowerCase())) {
    return { command: process.execPath, args };
  }
  return { command: "pi", args };
}

function toText(id: string, e: Exit): { text: string; isError: boolean } {
  if (e.killed) return { text: `[${id}] killed`, isError: true };
  const r = parseOutput(e.stdout);
  if (e.exitCode !== 0 || r.error) {
    const why = r.error ?? e.stderr.trim().slice(-2000) ?? "";
    return { text: `[${id}] failed (exit ${e.exitCode}): ${why}`, isError: true };
  }
  const text = formatResult(id, r);
  return { text: text.length > MAX_CHARS ? `${text.slice(0, MAX_CHARS)}\n…[truncated]` : text, isError: false };
}

export default function (pi: ExtensionAPI) {
  const runner = new Runner();

  pi.registerTool({
    name: "subagent",
    label: "Subagent",
    description:
      "Run a task in an ephemeral child pi with its own fresh context, e.g. a review with another model. " +
      "The child sees nothing of this conversation: put the full instruction, file paths and context in `task`. " +
      "model: e.g. anthropic/claude-fable-5-2 (default: current model). " +
      "tools: comma list, e.g. read,grep,find,ls for read-only (default: all tools). " +
      "cwd: run dir, e.g. another worktree (default: current). " +
      "wait: true if your next step needs the result (returns it here). " +
      "false to run in background: you get an id now and the result arrives later as a message, " +
      "so end your turn if you have nothing else to do.",
    parameters: Type.Object({
      task: Type.String({ description: "Full instruction for the child" }),
      model: Type.Optional(Type.String({ description: "Model id, e.g. anthropic/claude-fable-5-2" })),
      tools: Type.Optional(Type.String({ description: "Comma-separated tool allowlist" })),
      cwd: Type.Optional(Type.String({ description: "Working directory for the child" })),
      wait: Type.Optional(Type.Boolean({ description: "Wait for the result (default false)" })),
    }),
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const parent = {
        model: ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : undefined,
        thinking: ctx.thinkingLevel,
      };
      const inv = getPiInvocation(buildArgs(params, parent));
      const cwd = path.resolve(ctx.cwd, params.cwd ?? ".");
      const { id, done } = runner.start({ ...inv, cwd });

      if (params.wait) {
        const e = await waitOrDetach(done, signal);
        if (e !== "detached") {
          const r = toText(id, e);
          return { content: [{ type: "text", text: r.text }], details: { id }, isError: r.isError };
        }
      }

      done.then((e) => {
        if (e.killed) return;
        const r = toText(id, e);
        pi.sendMessage(
          { customType: "subagent-result", content: `Subagent ${id} finished:\n\n${r.text}`, display: true, details: { id } },
          { deliverAs: "followUp", triggerTurn: true },
        );
      });
      const how = params.wait ? "Wait cancelled, moved" : "Started";
      return { content: [{ type: "text", text: `${how} ${id} in background. Its result arrives as a message.` }], details: { id } };
    },
  });

  pi.on("session_shutdown", () => runner.killAll());
}
