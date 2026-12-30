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
});
