/** /gh-project <task>: the user picks the gh account before anything goes to the agent. The code asks, not the model. */
import { describe, expect, it, vi } from "vitest";
import { PROMPTS } from "../adhoc-commands-lib/prompts.ts";
import { registerPrompts } from "../adhoc-commands-lib/register-prompts.ts";

function load({ gitUser = "me", logins = "work\nme\n", pick = "me", idle = true } = {}) {
  const commands: Record<string, any> = {};
  const sendUserMessage = vi.fn();
  const registerMarkdownTransformer = vi.fn();
  const exec = vi.fn(async (cmd: string) => ({ stdout: cmd === "git" ? `${gitUser}\n` : logins, stderr: "", code: 0 }));
  registerPrompts({ registerCommand: (n: string, c: any) => { commands[n] = c; }, sendUserMessage, registerMarkdownTransformer, exec } as any, PROMPTS);
  const ui = { notify: vi.fn(), setEditorText: vi.fn(), select: vi.fn(async (_title: string, _options: string[]): Promise<string | undefined> => pick) };
  const run = (args: string) => commands["gh-project"].handler(args, { isIdle: () => idle, ui, cwd: "/repo" });
  const sent = () => sendUserMessage.mock.calls[0][0] as string;
  return { run, sent, exec, sendUserMessage, registerMarkdownTransformer, ...ui };
}

describe("/gh-project account", () => {
  it("asks each time, with the git user of the current folder first", async () => {
    const t = load();
    await t.run("add fix login");
    expect(t.exec).toHaveBeenCalledWith("git", ["config", "user.name"], { cwd: "/repo" });
    expect(t.select).toHaveBeenCalledWith("Which gh account? (git user: me)", ["me", "work"]);
  });

  it("sends the picked account, not the git user", async () => {
    const t = load({ pick: "work" });
    await t.run("add fix login");
    expect(t.sent()).toMatch(/: add fix login \[gh account: work\]$/);
    expect(t.sent()).not.toContain("[gh account: me]");
  });

  it.each([["stranger", "stranger"], ["", "not set"]])("git user %j has no gh account: asks with all accounts", async (gitUser, shown) => {
    const t = load({ gitUser });
    await t.run("add fix login");
    expect(t.select).toHaveBeenCalledWith(`Which gh account? (git user: ${shown})`, ["work", "me"]);
  });

  it("shows an account 1 time when GH_TOKEN repeats it", async () => {
    const t = load({ logins: "work\nme\nwork\n" });
    await t.run("add fix login");
    expect(t.select.mock.calls[0][1]).toEqual(["me", "work"]);
  });

  it("sends nothing when the user cancels, and keeps the typed text", async () => {
    const t = load();
    t.select.mockResolvedValueOnce(undefined);
    await t.run("add fix login");
    expect(t.sendUserMessage).not.toHaveBeenCalled();
    expect(t.setEditorText).toHaveBeenCalledWith("/gh-project add fix login");
  });

  it("sends nothing when no gh account works", async () => {
    const t = load({ logins: "" });
    await t.run("add fix login");
    expect(t.select).not.toHaveBeenCalled();
    expect(t.sendUserMessage).not.toHaveBeenCalled();
    expect(t.notify).toHaveBeenCalledWith(expect.stringContaining("gh auth status"), "error");
  });
});

describe("/gh-project prompt", () => {
  it("tells the agent to use only the picked account", async () => {
    const t = load();
    await t.run("add fix login");
    expect(t.sent()).toContain("T=$(gh auth token -u <account>) && GH_TOKEN=$T gh");
    expect(t.sent()).toContain("Do not run gh auth switch");
  });

  it("shows the typed text and the account on screen, not the prompt", async () => {
    const t = load();
    await t.run("add fix login");
    expect(t.registerMarkdownTransformer.mock.calls[0][0](t.sent())).toBe("/gh-project add fix login [gh account: me]");
  });

  it("needs text", async () => {
    const t = load();
    await t.run(" ");
    expect(t.notify).toHaveBeenCalledWith("Usage: /gh-project <task>", "warning");
    expect(t.select).not.toHaveBeenCalled();
  });

  it("does not ask when the agent is busy", async () => {
    const t = load({ idle: false });
    await t.run("add fix login");
    expect(t.select).not.toHaveBeenCalled();
    expect(t.sendUserMessage).not.toHaveBeenCalled();
  });
});
