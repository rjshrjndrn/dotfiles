/** /gh-project <task>: the global git user is the gh account. The code asks only when the repo has a different git user. */
import { describe, expect, it, vi } from "vitest";
import { PROMPTS } from "../adhoc-commands-lib/prompts.ts";
import { registerPrompts } from "../adhoc-commands-lib/register-prompts.ts";

const ME = "user.name me\nuser.email me@x.io\n";

/** `repo` is what the repo adds to the global git config. */
function load({ global = ME, repo = "", logins = "work\nme\n", pick = "me", idle = true } = {}) {
  const commands: Record<string, any> = {};
  const sendUserMessage = vi.fn();
  const registerMarkdownTransformer = vi.fn();
  const exec = vi.fn(async (cmd: string, args: string[]) => ({
    stdout: cmd !== "git" ? logins : args.includes("--global") ? global : global + repo,
    stderr: "",
    code: 0,
  }));
  registerPrompts({ registerCommand: (n: string, c: any) => { commands[n] = c; }, sendUserMessage, registerMarkdownTransformer, exec, on: vi.fn() } as any, PROMPTS);
  const ui = { notify: vi.fn(), setEditorText: vi.fn(), select: vi.fn(async (_title: string, _options: string[]): Promise<string | undefined> => pick) };
  const run = (args: string) => commands["gh-project"].handler(args, { isIdle: () => idle, ui, cwd: "/repo" });
  const sent = () => sendUserMessage.mock.calls[0][0] as string;
  return { run, sent, exec, sendUserMessage, registerMarkdownTransformer, ...ui };
}

describe("/gh-project account", () => {
  it.each([
    ["the repo sets no user", ""],
    ["the repo repeats the global user", ME],
  ])("uses the global git user and does not ask when %s", async (_name, repo) => {
    const t = load({ repo, pick: "work" });
    await t.run("add fix login");
    expect(t.select).not.toHaveBeenCalled();
    expect(t.sent()).toMatch(/: add fix login \[gh account: me\]$/);
    for (const [, , options] of t.exec.mock.calls as any[]) expect(options).toEqual({ cwd: "/repo" });
  });

  it("asks when the repo has a different user, with the repo user first", async () => {
    const t = load({ repo: "user.name work\nuser.email work@x.io\n", logins: "me\nwork\n", pick: "work" });
    await t.run("add fix login");
    expect(t.select).toHaveBeenCalledWith("Which gh account? (git user: work, global: me)", ["work", "me"]);
    expect(t.sent()).toMatch(/: add fix login \[gh account: work\]$/);
  });

  it("asks when the repo changes only the email", async () => {
    const t = load({ repo: "user.email work@x.io\n" });
    await t.run("add fix login");
    expect(t.select).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["user.name stranger\n", "stranger"],
    ["", "not set"],
  ])("asks when the global user %j has no gh account", async (global, shown) => {
    const t = load({ global });
    await t.run("add fix login");
    expect(t.select).toHaveBeenCalledWith(`Which gh account? (git user: ${shown}, global: ${shown})`, ["work", "me"]);
  });

  it("shows an account 1 time when GH_TOKEN repeats it", async () => {
    const t = load({ repo: "user.name work\n", logins: "work\nme\nwork\n" });
    await t.run("add fix login");
    expect(t.select.mock.calls[0][1]).toEqual(["work", "me"]);
  });

  it("sends nothing when the user cancels, and keeps the typed text", async () => {
    const t = load({ repo: "user.name work\n" });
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
    expect(t.exec).not.toHaveBeenCalled();
  });

  it("does nothing during /compact: not idle, no active run", async () => {
    const t = load({ idle: false });
    await t.run("add fix login");
    expect(t.exec).not.toHaveBeenCalled();
    expect(t.sendUserMessage).not.toHaveBeenCalled();
  });
});
