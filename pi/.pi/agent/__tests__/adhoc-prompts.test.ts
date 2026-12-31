/** Prompt commands: 1 entry in the PROMPTS list is 1 command. No own file, no own code. */
import { describe, expect, it, vi } from "vitest";
import { BACKGROUND, type PromptCommand, registerPrompts } from "../adhoc-commands-lib/register-prompts.ts";
import { PROMPTS } from "../adhoc-commands-lib/prompts.ts";

function load(list: Record<string, PromptCommand>, idle = true) {
  const commands: Record<string, any> = {};
  const sendUserMessage = vi.fn();
  const registerMarkdownTransformer = vi.fn();
  const events: Record<string, () => void> = {};
  const on = (event: string, handler: () => void) => { events[event] = handler; };
  registerPrompts({ registerCommand: (n: string, c: any) => { commands[n] = c; }, sendUserMessage, registerMarkdownTransformer, on } as any, list);
  const ui = { notify: vi.fn(), setEditorText: vi.fn() };
  const state = { idle };
  const run = (name: string, args: string) => commands[name].handler(args, { isIdle: () => state.idle, ui });
  return { commands, run, events, state, sendUserMessage, registerMarkdownTransformer, ...ui };
}

describe("registerPrompts", () => {
  it("makes a command from a description and a prompt only", async () => {
    const t = load({ hello: { description: "Say hello", prompt: "say hello" } });
    expect(t.commands.hello.description).toBe("Say hello");
    await t.run("hello", "to Bob");
    expect(t.sendUserMessage.mock.calls).toEqual([["say hello: to Bob", { deliverAs: "followUp" }]]);
    expect(t.registerMarkdownTransformer).not.toHaveBeenCalled();
  });

  it("sends nothing when the agent is busy, and puts the command back in the editor", async () => {
    const t = load({ hello: { description: "Say hello", prompt: "say hello" } }, false);
    await t.run("hello", "to Bob");
    expect(t.sendUserMessage).not.toHaveBeenCalled();
    expect(t.setEditorText).toHaveBeenCalledWith("/hello to Bob");
    expect(t.notify).toHaveBeenCalledWith(expect.stringContaining("busy"), "warning");
  });
});

/** async: the main agent gives the task to a background subagent and continues its own task. */
describe("async", () => {
  const list = { hello: { description: "Say hello", prompt: "say hello", hide: true, async: true } };

  it("sends the command into an active run, after the current tool calls", async () => {
    const t = load(list, false);
    t.events.agent_start();
    await t.run("hello", "to Bob");
    expect(t.sendUserMessage.mock.calls).toEqual([[`${BACKGROUND}\nsay hello: to Bob`, { deliverAs: "steer" }]]);
    expect(t.setEditorText).not.toHaveBeenCalled();
  });

  it("sends the same message when the agent is idle", async () => {
    const t = load(list);
    await t.run("hello", "to Bob");
    expect(t.sendUserMessage.mock.calls).toEqual([[`${BACKGROUND}\nsay hello: to Bob`, { deliverAs: "steer" }]]);
  });

  it("puts the command back in the editor during /compact: not idle, no active run", async () => {
    const t = load(list, false);
    t.events.agent_start();
    t.events.agent_settled();
    await t.run("hello", "to Bob");
    expect(t.sendUserMessage).not.toHaveBeenCalled();
    expect(t.setEditorText).toHaveBeenCalledWith("/hello to Bob");
  });

  it("puts the command back when /compact starts while the suffix asks the user", async () => {
    const suffix = async () => { t.state.idle = false; return "[x]"; };
    const t = load({ hello: { ...list.hello, suffix } });
    await t.run("hello", "to Bob");
    expect(t.sendUserMessage).not.toHaveBeenCalled();
    expect(t.setEditorText).toHaveBeenCalledWith("/hello to Bob");
  });

  it.each([["", "/hello"], ["to Bob", "/hello to Bob"]])("/hello %j shows %j on screen", async (args, screen) => {
    const t = load(list);
    await t.run("hello", args);
    expect(t.registerMarkdownTransformer.mock.calls[0][0](t.sendUserMessage.mock.calls[0][0])).toBe(screen);
  });

  it("tells the main agent to start a background subagent and not to wait", () => {
    expect(BACKGROUND).toContain("subagent tool");
    expect(BACKGROUND).toContain("wait: false");
    expect(BACKGROUND).toContain("continue your current task");
  });
});

describe("hide with a text prompt", () => {
  const t = load({ hello: { description: "Say hello", prompt: "say hello", hide: true } });
  const show = (text: string) => t.registerMarkdownTransformer.mock.calls[0][0](text);

  it.each([
    ["", "/hello"],
    ["to Bob", "/hello to Bob"],
    ["to Bob: now", "/hello to Bob: now"],
  ])("/hello %j shows %j", async (args, screen) => {
    t.sendUserMessage.mockClear();
    await t.run("hello", args);
    expect(show(t.sendUserMessage.mock.calls[0][0])).toBe(screen);
  });

  it("registers 1 transformer for all hidden commands: pi keeps only the last one of an extension", () => {
    const two = load({
      hello: { description: "Say hello", prompt: "say hello", hide: true },
      bye: { description: "Say bye", prompt: (text) => `say bye\n${text}`, hide: true },
    });
    expect(two.registerMarkdownTransformer).toHaveBeenCalledTimes(1);
    const draw = two.registerMarkdownTransformer.mock.calls[0][0];
    expect(draw("say hello: to Bob")).toBe("/hello to Bob");
    expect(draw("say bye\nto Bob")).toBe("/bye to Bob");
  });

  it.each(["say hello to Bob", "say hellos", "please say hello"])("does not change the typed message %j", (text) => {
    expect(show(text)).toBe(text);
  });
});

describe("PROMPTS", () => {
  it.each([
    ["", "clock time in clockify, include proper tag as well"],
    ["  ", "clock time in clockify, include proper tag as well"],
    ["5h in ops", "clock time in clockify, include proper tag as well: 5h in ops"],
  ])("/clockify %j sends %j", async (args, message) => {
    const t = load(PROMPTS);
    await t.run("clockify", args);
    expect(t.sendUserMessage.mock.calls).toEqual([[`${BACKGROUND}\n${message}`, { deliverAs: "steer" }]]);
  });

  it("/clockify hides its prompt", () => {
    expect(PROMPTS.clockify.hide).toBe(true);
  });

  it("only /clockify and /gh-project run in the background", () => {
    expect(Object.keys(PROMPTS).filter((name) => PROMPTS[name].async)).toEqual(["clockify", "gh-project"]);
  });
});
