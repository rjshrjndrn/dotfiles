/** Asks which gh account to use. The first choice is the git user of the folder: the repo user, else the global user. */

import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";

export async function askAccount(pi: ExtensionAPI, ctx: ExtensionCommandContext): Promise<string | undefined> {
  const run = async (command: string, args: string[]) => (await pi.exec(command, args, { cwd: ctx.cwd })).stdout.trim();
  const [gitUser, list] = await Promise.all([
    run("git", ["config", "user.name"]),
    run("gh", ["auth", "status", "-h", "github.com", "--json", "hosts", "--jq", '.hosts[][] | select(.state=="success") | .login']),
  ]);

  // Set: gh lists an account 2 times when GH_TOKEN holds its token.
  const logins = [...new Set(list.split("\n").filter(Boolean))];
  if (!logins.length) {
    ctx.ui.notify("No gh account works. Check: gh auth status", "error");
    return undefined;
  }
  logins.sort((a, b) => Number(b === gitUser) - Number(a === gitUser));

  const account = await ctx.ui.select(`Which gh account? (git user: ${gitUser || "not set"})`, logins);
  return account && `[gh account: ${account}]`;
}
