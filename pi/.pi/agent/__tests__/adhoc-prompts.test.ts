/** Prompt commands: 1 entry in the PROMPTS list is 1 command. No own file, no own code. */
import { describe, expect, it, vi } from "vitest";
import { type PromptCommand, registerPrompts } from "../adhoc-commands-lib/register-prompts.ts";
import { PROMPTS } from "../adhoc-commands-lib/prompts.ts";

function load(list: Record<string, PromptCommand>, idle = true) {
  const commands: Record<string, any> = {};
  const sendUserMessage = vi.fn();
  const registerMarkdownTransformer = vi.fn();
  registerPrompts({ registerCommand: (n: string, c: any) => { commands[n] = c; }, sendUserMessage, registerMarkdownTransformer } as any, list);
  const ui = { notify: vi.fn(), setEditorText: vi.fn() };
  const run = (name: string, args: string) => commands[name].handler(args, { isIdle: () => idle, ui });
  return { commands, run, sendUserMessage, registerMarkdownTransformer, ...ui };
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
    ["", "clock time in clockify"],
    ["  ", "clock time in clockify"],
    ["5h in ops", "clock time in clockify: 5h in ops"],
  ])("/clockify %j sends %j", async (args, message) => {
    const t = load(PROMPTS);
    await t.run("clockify", args);
    expect(t.sendUserMessage.mock.calls).toEqual([[message, { deliverAs: "followUp" }]]);
  });

  it("/clockify hides its prompt", () => {
    expect(PROMPTS.clockify.hide).toBe(true);
  });
});
