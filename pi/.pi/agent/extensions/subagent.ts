/**
 * Subagent Extension
 *
 * Lets the main agent hand a task to a child pi, e.g. "review the arch
 * with fable". No roles: the main agent writes the full instruction and
 * picks model, tools and cwd. The child keeps a session for each parent
 * session and name (default name: the model id; "none": throwaway).
 *
 *   subagent {task, model?, tools?, cwd?, wait?, session?}
 *        │ spawn pi --mode rpc --session ~/.pi/agent/subagent-sessions/<parent>/<name>.jsonl  (none: --no-session)
 *        │ task on stdin as send 0; stdin closes when the child is idle (RpcReader)
 *        ├─ wait: true  ──▶ await child ──▶ tool result (Esc: move to background)
 *        └─ wait: false ──▶ return id now ──▶ on close: sendMessage(followUp, triggerTurn)
 *   subagent_ctl {action: list|status|kill|send, id?, message?}  send: a message into the running child
 *   tree above the input bar: running children with their last calls; finished ones until the next prompt
 *   session_shutdown ──▶ kill running children
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Type } from "typebox";
import { type ExtensionAPI, getMarkdownTheme } from "@earendil-works/pi-coding-agent";
import { StringEnum } from "@earendil-works/pi-ai";
import { Markdown, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { buildArgs, ctlSend, formatEntry, toText, Runner, waitOrDetach } from "../subagent-lib/run.ts";
import { formatTree, type ResultDetails, resultLine } from "../subagent-lib/tree.ts";
import { markerFor, prepare, resolveSession, sessionPath } from "../subagent-lib/session.ts";

const SESSION_ROOT = path.join(os.homedir(), ".pi", "agent", "subagent-sessions");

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

export default function (pi: ExtensionAPI) {
  // A child's background grandchild would die when the child exits; only the main agent spawns.
  if (process.env.PI_SUBAGENT) return;
  const runner = new Runner();
  // Dropped on shutdown: a captured ctx throws after session replacement.
  let ui: { notify(msg: string, type?: "error"): void } | undefined;
  let tui: { requestRender(): void } | undefined;
  let ticker: ReturnType<typeof setInterval> | undefined;
  const dismissed = new Set<string>(); // finished children hidden since the next prompt
  const shown = () => runner.list().filter((e) => !dismissed.has(e.id));
  const redraw = () => {
    tui?.requestRender();
    pi.events.emit("subagents:list", shown()); // the same list for the pi web view (pi-tap)
    const running = runner.running() > 0;
    if (running && !ticker) ticker = setInterval(() => tui?.requestRender(), 1000); // the age counts up
    if (!running && ticker) ticker = void clearInterval(ticker);
  };
  runner.onChange = redraw;
  pi.on("session_start", (_e, ctx) => {
    if (!ctx.hasUI) return;
    ui = ctx.ui;
    const measure = { truncateToWidth, visibleWidth };
    ctx.ui.setWidget("subagents", (t, theme) => {
      tui = t;
      return { render: (width: number) => formatTree(shown(), Date.now(), width, theme, measure), invalidate() {} };
    });
  });
  // A background result: one line, Ctrl+O shows the full text. The model always gets the full text.
  pi.registerMessageRenderer<ResultDetails>("subagent-result", (message, { expanded, outputPad }, theme) => {
    const text = typeof message.content === "string" ? message.content : message.content.map((c) => (c.type === "text" ? c.text : "")).join("\n");
    if (expanded || !message.details) return new Markdown(text, outputPad, 0, getMarkdownTheme());
    const d = message.details;
    return { render: (width: number) => [resultLine(d, message.timestamp, width, theme, { truncateToWidth, visibleWidth })], invalidate() {} };
  });
  pi.on("input", () => {
    for (const e of runner.list()) if (e.state !== "running") dismissed.add(e.id);
    redraw();
  });

  pi.registerTool({
    name: "subagent",
    exposure: "deferred",
    label: "Subagent",
    description:
      "Run a task in a child pi with its own context, e.g. a review with another model. " +
      "The child sees nothing of this conversation. Write `task` like a reference paper: " +
      "(1) known facts with exact file paths, line numbers, values and decisions already made, " +
      "marked 'verify, do not trust' where unproven, so the child does not spend turns finding them again; " +
      "(2) open questions ('what is wrong', 'what is missing', 'what would you delete'), not a yes/no checklist; " +
      "(3) 'report anything outside this list that matters'. " +
      "model: e.g. anthropic/claude-fable-5-2 (default: current model). " +
      "tools: comma list, e.g. read,grep,find,ls for read-only (default: all tools). " +
      "cwd: run dir, e.g. another worktree (default: current). " +
      "wait: true if your next step needs the result (returns it here). " +
      "false to run in background: you get an id now and the result arrives later as a message, " +
      "so end your turn if you have nothing else to do. " +
      "To correct or add to a running child, use subagent_ctl send; do not kill it and start again. " +
      "session: the child keeps its context across calls in this session (default name: the model id, e.g. claude-fable-5-2; " +
      "if that one is busy: claude-fable-5-2-2, -3, …), " +
      "so in a later round send only what changed, not the full facts again. " +
      "Give a name (e.g. todo-review) for a new topic, or 'none' for a throwaway child. " +
      "The result starts with [name: new | round N · ctx Nk]; 'new' means the child has no earlier rounds.",
    parameters: Type.Object({
      task: Type.String({ description: "Known facts (paths, lines, decisions) + open questions + expected output" }),
      model: Type.Optional(Type.String({ description: "Model id, e.g. anthropic/claude-fable-5-2" })),
      tools: Type.Optional(Type.String({ description: "Comma-separated tool allowlist" })),
      cwd: Type.Optional(Type.String({ description: "Working directory for the child" })),
      wait: Type.Optional(Type.Boolean({ description: "Wait for the result (default false)" })),
      session: Type.Optional(Type.String({ description: "Session name to keep across calls (default: model id), or 'none' for a throwaway child" })),
    }),
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const parent = {
        model: ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : undefined,
        thinking: ctx.thinkingLevel,
      };
      const cwd = path.resolve(ctx.cwd, params.cwd ?? ".");
      const sm = ctx.sessionManager;
      const busy = (n: string) => !!runner.busy(sessionPath(SESSION_ROOT, sm.getSessionId(), n));
      const name = resolveSession(params.session, { model: params.model ?? parent.model, parentSaved: !!sm.getSessionFile(), busy });
      let sessionFile: string | undefined;
      if (name !== undefined) {
        // No await from here to runner.start: parallel calls on one name see each other as busy.
        const p = prepare(name, { parentId: sm.getSessionId(), parentFile: sm.getSessionFile(), root: SESSION_ROOT, cwd, busy: (f) => runner.busy(f) });
        if ("error" in p) return { content: [{ type: "text", text: p.error }], details: {}, isError: true };
        sessionFile = p.file;
        fs.mkdirSync(path.dirname(sessionFile), { recursive: true });
      }
      const inv = getPiInvocation(buildArgs({ ...params, sessionFile }, parent));
      const { id, done } = runner.start({ ...inv, cwd, rpc: { task: params.task }, meta: { model: params.model ?? parent.model, task: params.task, session: name, sessionFile } });
      const withMarker = (text: string) => (name !== undefined && sessionFile ? `${markerFor(name, sessionFile)}\n\n${text}` : text);

      if (params.wait) {
        const e = await waitOrDetach(done, signal);
        if (e !== "detached") {
          const r = toText(id, e);
          return { content: [{ type: "text", text: withMarker(r.text) }], details: { id }, isError: r.isError };
        }
      }

      done.then((e) => {
        if (e.killed) return;
        const r = toText(id, e);
        const { state, model, task, startedAt, endedAt, cost, session } = runner.get(id) ?? {};
        const details: ResultDetails = { id, state, model, task, startedAt, endedAt, cost, session };
        pi.sendMessage(
          { customType: "subagent-result", content: `Subagent ${id} finished:\n\n${withMarker(r.text)}`, display: true, details },
          { deliverAs: "followUp", triggerTurn: true },
        );
      }).catch((err) => ui?.notify(`subagent ${id}: result lost: ${err}`, "error")); // an unhandled rejection would stop pi
      const how = params.wait ? "Wait cancelled, moved" : "Started";
      const log = runner.get(id)?.log;
      return {
        content: [{ type: "text", text: `${how} ${id} in background. Its result arrives as a message. Log: ${log}` }],
        details: { id, log },
      };
    },
  });

  pi.registerTool({
    name: "subagent_ctl",
    exposure: "deferred",
    label: "Subagent control",
    description:
      "Manage subagents of this session. list: all subagents with state, age, model and task. " +
      "status: one subagent (needs id). kill: stop a running subagent (needs id); its result is dropped. " +
      "send: give a running subagent a message (needs id and message), e.g. a correction or more facts; " +
      "it goes into the current run at the next turn, and the answer comes in the subagent result. " +
        "Each line ends with the child's JSONL event log (tool_execution_start, message_end, stderr): " +
        "query it with jq or tail to see what a running subagent is doing.",
    parameters: Type.Object({
      action: StringEnum(["list", "status", "kill", "send"] as const),
      id: Type.Optional(Type.String({ description: "Subagent id, e.g. sub-2" })),
      message: Type.Optional(Type.String({ description: "send: the message for the subagent" })),
    }),
    async execute(_toolCallId, params) {
      const reply = (text: string, isError = false) => ({ content: [{ type: "text" as const, text }], details: {}, isError });
      const now = Date.now();
      if (params.action === "list") {
        const all = runner.list();
        return reply(all.length ? all.map((e) => formatEntry(e, now)).join("\n") : "No subagents in this session.");
      }
      if (!params.id) return reply(`${params.action} needs an id`, true);
      const e = runner.get(params.id);
      if (!e) return reply(`Unknown subagent ${params.id}`, true);
      if (params.action === "status") return reply(formatEntry(e, now));
      if (params.action === "send") {
        const r = ctlSend(runner, params.id, params.message ?? "");
        return reply(r.text, r.isError);
      }
      if (!runner.kill(params.id)) return reply(`${params.id} is not running (${e.state})`, true);
      return reply(`Killed ${params.id}`);
    },
  });

  pi.on("session_shutdown", async () => {
    ui = tui = undefined;
    if (ticker) ticker = void clearInterval(ticker);
    await runner.shutdown(2000);
  });
}
