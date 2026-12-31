/** The gh account is the global git user. Asks only when the repo has a different git user, or that user has no gh account. */

import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";

const USER = ["--get-regexp", "^user\\.(name|email)$"];
const nameIn = (config: string[]) => config.findLast((line) => line.startsWith("user.name "))?.slice("user.name ".length);

export async function ghAccount(pi: ExtensionAPI, ctx: ExtensionCommandContext): Promise<string | undefined> {
  const lines = async (command: string, args: string[]) =>
    (await pi.exec(command, args, { cwd: ctx.cwd })).stdout.split("\n").filter(Boolean);
  const [globalUser, user, list] = await Promise.all([
    lines("git", ["config", "--global", ...USER]),
    lines("git", ["config", ...USER]), // the global lines, then the lines that the repo or an includeIf adds
    lines("gh", ["auth", "status", "-h", "github.com", "--json", "hosts", "--jq", '.hosts[][] | select(.state=="success") | .login']),
  ]);

  // Set: gh lists an account 2 times when GH_TOKEN holds its token.
  const logins = [...new Set(list)];
  if (!logins.length) {
    ctx.ui.notify("No gh account works. Check: gh auth status", "error");
    return undefined;
  }

  const gitUser = nameIn(user);
  const sameUser = user.every((line) => globalUser.includes(line));
  if (gitUser && sameUser && logins.includes(gitUser)) return `[gh account: ${gitUser}]`;

  logins.sort((a, b) => Number(b === gitUser) - Number(a === gitUser));
  const title = `Which gh account? (git user: ${gitUser ?? "not set"}, global: ${nameIn(globalUser) ?? "not set"})`;
  const account = await ctx.ui.select(title, logins);
  return account && `[gh account: ${account}]`;
}
