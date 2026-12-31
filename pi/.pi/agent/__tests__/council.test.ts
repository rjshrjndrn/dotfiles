/**
 * /council <goal>: 1 user message to the main agent, with the goal word for
 * word and the instructions to run the council. The command itself calls no
 * model and starts no agent.
 */
import { describe, expect, it, vi } from "vitest";
import { buildCouncilMessage, COUNCIL } from "../adhoc-commands-lib/council/prompt.ts";
import { PROMPTS } from "../adhoc-commands-lib/prompts.ts";
import { registerPrompts } from "../adhoc-commands-lib/register-prompts.ts";

function load(idle = true) {
  const commands: Record<string, any> = {};
  const sendUserMessage = vi.fn();
  const registerMarkdownTransformer = vi.fn();
  registerPrompts({ registerCommand: (n: string, c: any) => { commands[n] = c; }, sendUserMessage, registerMarkdownTransformer, on: vi.fn() } as any, PROMPTS);
  const ui = { notify: vi.fn(), setEditorText: vi.fn() };
  const run = (args: string) => commands.council.handler(args, { isIdle: () => idle, ui });
  return { run, sendUserMessage, registerMarkdownTransformer, ...ui };
}

const GOALS = {
  plain: "make the tests fast",
  quotes: `say "hi" and 'bye' and \`now\``,
  dollar: "cost $& $1 $$ $` ${HOME}",
  newlines: "line 1\n\n  line 2\n",
  slash: "/compact is slow, repair it",
  "a closing tag": "keep </goal> in the text",
};

describe("buildCouncilMessage", () => {
  it.each(Object.entries(GOALS))("ends with the goal word for word: %s", (_name, goal) => {
    const message = buildCouncilMessage(goal);
    expect(message.startsWith(COUNCIL)).toBe(true);
    expect(message.endsWith(`\n${goal}`)).toBe(true);
  });

  it("does not start with a slash, so pi never reads it as a command", () => {
    expect(buildCouncilMessage(GOALS.slash)).not.toMatch(/^\s*\//);
  });
});

/** The agent pays for this text in each request. */
describe("COUNCIL", () => {
  it("has a maximum of 980 words", () => {
    expect(COUNCIL.trim().split(/\s+/).length).toBeLessThanOrEqual(980);
  });

  it.each([
    "`subagent`", "`subagent_ctl`", "anthropic/claude-fable-5-2", "anthropic/claude-opus-5-6",
    "BRIEF", "DECISIONS", "SLICE", "REPORT", "REVIEW", "`decisions.md`",
    "verify, do not trust", "Done when", "Stop rule", "Size rule", "own clone", 'Wait for "go"', "2 alternatives", "Never push",
    "**Documenter**", "`diagram-design`", "`humanizer`", "`skill_search`", "ASD-STE100",
  ])("names %s", (part) => {
    expect(COUNCIL).toContain(part);
  });

  it("has a to-do list with the documents and diagrams as an own step", () => {
    expect(COUNCIL).toMatch(/to-do list \(`todo`\): 1 step for each slice, .*documents and diagrams.*last review.*merge/);
  });

  it("has the documents written before the last review, so the critic checks them too", () => {
    const end = COUNCIL.slice(COUNCIL.indexOf("# End"));
    expect(end.indexOf("documenter")).toBeGreaterThan(-1);
    expect(end.indexOf("documenter")).toBeLessThan(end.indexOf("1 last review"));
  });

  it("has no name, path or address of the project that it comes from", () => {
    expect(COUNCIL).not.toMatch(/roam|skynet|dotfiles|\/tmp|\/home|~\/|https?:|\b\d+\.\d+\.\d+\.\d+\b|\b\d{4,5}\b/i);
  });
});

describe("/council", () => {
  it.each(Object.entries(GOALS))("sends 1 message and leaves the editor alone: %s", async (_name, goal) => {
    const t = load();
    await t.run(goal);
    // followUp: if a run starts at the same moment, pi queues the message. Without it, pi drops the message.
    expect(t.sendUserMessage.mock.calls).toEqual([[buildCouncilMessage(goal), { deliverAs: "followUp" }]]);
    expect(t.setEditorText).not.toHaveBeenCalled();
  });

  it.each(["", "  \n "])("without a goal: usage, nothing sent (%j)", async (args) => {
    const t = load();
    await t.run(args);
    expect(t.sendUserMessage).not.toHaveBeenCalled();
    expect(t.notify).toHaveBeenCalledWith(expect.stringContaining("/council <goal>"), expect.any(String));
  });

  // pi drops a message that comes during /compact, and `isIdle` cannot tell /compact from a run.
  it("busy agent: nothing sent, the command goes back in the editor, and the notice says so", async () => {
    const t = load(false);
    await t.run(GOALS.newlines);
    expect(t.sendUserMessage).not.toHaveBeenCalled();
    expect(t.setEditorText.mock.calls).toEqual([[`/council ${GOALS.newlines}`]]);
    expect(t.notify).toHaveBeenCalledWith(expect.stringMatching(/busy.*nothing.*sent.*editor/is), "warning");
  });
});

/** Screen only: the model and the session file keep the full message. */
describe("the council message on screen", () => {
  const [draw, options] = load().registerMarkdownTransformer.mock.calls[0] ?? [];

  it.each(Object.entries(GOALS))("shows only the command and the goal word for word: %s", (_name, goal) => {
    expect(draw(buildCouncilMessage(goal))).toBe(`/council ${goal}`);
  });

  it.each(["hello", "", "/council x", COUNCIL, `Look at this: ${buildCouncilMessage("x")}`])("leaves other text alone (%#)", (text) => {
    expect(draw(text)).toBe(text);
  });

  it("applies to user messages only", () => {
    expect(options).toEqual({ messageTypes: ["user"] });
  });
});
