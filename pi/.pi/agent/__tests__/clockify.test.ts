/** /clockify [text]: 1 user message to the main agent. The command itself calls no model and no Clockify API. */
import { describe, expect, it, vi } from "vitest";
import { registerClockify } from "../adhoc-commands-lib/clockify/command.ts";

function load(idle = true) {
  const commands: Record<string, any> = {};
  const sendUserMessage = vi.fn();
  registerClockify({ registerCommand: (n: string, c: any) => { commands[n] = c; }, sendUserMessage } as any);
  const ui = { notify: vi.fn(), setEditorText: vi.fn() };
  const run = (args: string) => commands.clockify.handler(args, { isIdle: () => idle, ui });
  return { run, sendUserMessage, ...ui };
}

describe("/clockify", () => {
  it.each([
    ["", "clock time in clockify"],
    ["  ", "clock time in clockify"],
    ["5h in ops", "clock time in clockify: 5h in ops"],
  ])("%j sends %j", async (args, message) => {
    const t = load();
    await t.run(args);
    expect(t.sendUserMessage.mock.calls).toEqual([[message, { deliverAs: "followUp" }]]);
  });

  it("sends nothing when the agent is busy, and puts the command back in the editor", async () => {
    const t = load(false);
    await t.run("5h in ops");
    expect(t.sendUserMessage).not.toHaveBeenCalled();
    expect(t.setEditorText).toHaveBeenCalledWith("/clockify 5h in ops");
    expect(t.notify).toHaveBeenCalledWith(expect.stringContaining("busy"), "warning");
  });
});
