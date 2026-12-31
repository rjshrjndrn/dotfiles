# Remote machines for Roam

Agents do heavy work on other machines. A GitHub Codespace runs only while an agent uses it, because it has a monthly quota.

```
 agent: roam-codespace up ──▶ a subagent works on the Codespace
                                        │
 plugin, each minute: does an agent run there?
        yes ──▶ it stays on
        no, for 10 minutes ──▶ stop

 Roam is off, or the plugin or a stop fails ──▶ after 3 minutes the connection ends ──▶ GitHub stops it after 10 more
```

## Commands

| Command | It does |
|---|---|
| `roam-codespace up` | Starts the Codespace, or makes one. The first agent there has 10 minutes to begin |
| `roam-codespace state` | Shows the state |
| `roam-codespace down` | Stops it at once, also during work. Its disk stays |

## Install

You need `gh` with the right `codespace`, and Roam from the [install steps](../README.md#install).

```sh
R=~/dotfiles/roam/machines
ln -s $R/codespace.sh ~/.local/bin/roam-codespace
ln -s $R/AGENTS.md ~/.config/pi/AGENTS.md      # the rules for the agents. If you have this file: copy the text into it
pi-roam plugin install $R --yes
```

Then add this to `~/.ssh/config`, and add the SSH host `codespace` on the Roam page. The plugin finds the machine by this name.

```
Host codespace
  User codespace
  ProxyCommand ~/.local/bin/roam-codespace proxy
  IdentityFile ~/.ssh/codespaces.auto
  IdentitiesOnly yes
```

An InstaBox needs only a host in `~/.ssh/config`. Its user name works as a password: keep it out of git.

## Limits

- **Only an agent counts as use.** A background job, or a terminal that you open, does not keep the Codespace on.
- **A command without output for 3 hours does not count.** Without this limit, a command that hangs uses the whole quota.
- **There is no automatic start.** Without `up`, Roam cannot connect, and the error names the command.

Tests: `make test`. The rules are in [model/Codespace.tla](model/Codespace.tla). Its check
needs up to 3 GB and some minutes, so run [check.sh](model/check.sh) on an InstaBox.
