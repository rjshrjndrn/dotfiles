# pi's terminal and your extensions on Pi Roam
Roam does the work and keeps the sessions. The terminal shows a session on pi's own screen and sends what you type.

```
  pi's screen  ── prompt, steer, stop, move ──▶  Roam server  ◀──▶  web page
  (tui/)       ◀── entries, live text ─────────  + 3 plugins: tree/, tla-gate/, ext/
```

## Install

You need Linux, `git`, `make`, `curl`, `jq`, `rg` (ripgrep), [mise](https://mise.jdx.dev), and `uv` or `pipx`. Node comes
from mise. The steps use `~/dotfiles`; it must stay there, because Roam links to it. Do not use a git worktree that you
will remove.

`rg` must be in the `PATH` of the shell that runs `pi-roam start` or `pi-roam restart`, because the agent gets that `PATH`.
Without it, `acm_recall` cannot search your old pi sessions, and its answer says so.

**1. The packages** (about 1.2 GB):

```sh
cd ~/dotfiles/roam && make install
```

**2. The command.** Put this line in your shell's start file, and run it now:

```sh
pi-roam() { mise x node@26 -- ~/dotfiles/roam/node_modules/.bin/pi-roam "$@"; }
```

**3. The server.** `pi-roam` starts it in the background, on port 8799, and prints a link. Open the link in a browser on
this machine: it works 1 time, for 10 minutes. Run `pi-roam` again for a new link, and after each start of the machine.

**4. A model.** On the page, choose a model provider and sign in.

**5. The 3 plugins:**

```sh
for p in tree tla-gate ext; do pi-roam plugin install ~/dotfiles/roam/$p --yes; done
pi-roam plugin list | grep yours    # 3 lines, each with "on" and a version
```

**6. A token for the terminal.** It is a sign-in as you, so keep the file private. Run this on the server's machine:

```sh
link=$(pi-roam | grep -o 'http[^ ]*#.*')
(umask 077; printf '{"token":"%s"}' "${link#*#}" | curl -sS --json @- "${link%#*}" | jq -er .token > ~/.config/pi-roam-token)
```

**7. Your packages, MCP servers and rules:** [decisions.md](decisions.md#your-steps) has these steps.

## Start the terminal

Make the first session on the page: **Coding**, then send a message. For work in a repo, choose its project there. Then:

```sh
cd ~/dotfiles/roam
URL=ws://127.0.0.1:8799/chord
PI_ROAM_TOKEN=$(cat ~/.config/pi-roam-token) mise x node@26 -- node tui/bin/pi-roam-tui.mjs \
  --url "$URL" --pi-dir ../pi/.pi/agent \
  --extension ext/terminal/omp.ts --extension ext/terminal/cc.ts --extension ext/terminal/shell.ts
```

- Type the number of a session. `--session <id>` opens one at once; the exit prints the id.
- For a server on another machine, `URL` is `wss://<server>/chord`, and the token comes from there.
- `--pi-dir` takes your keys and `hideThinkingBlock`, and nothing else.
- For your footer or tmux signs, add `--extension ../pi/.pi/agent/extensions/footer.ts` or `tmux-attention.ts`. The
  footer can miss the folder, branch, session name, tok/s and `@` search.

## Update and stop

```sh
pi-roam stop                                               # ends all runs; the sessions stay
cd ~/dotfiles && git pull && cd roam && make install && pi-roam
```

`--port` is for 1 start: `pi-roam restart` goes back to 8799. To keep another port, write `{"port": 8800}` in
`~/.config/pi/server/default/pi.json`. After a change in a plugin only, `pi-roam apply` is sufficient. `/quit` closes
the terminal; a run on Roam goes on.

## What works

| Type | It does |
|---|---|
| Enter, Alt+Enter | Sends. In a run, Enter steers and Alt+Enter queues |
| Esc | Stops 1 thing: a command, a compaction, the run or a branch summary |
| Alt+Up | Takes your queued and stopped messages back to the editor, also those from the web page |
| Tab, Right | Takes the grey text, a guess of your next message |
| `@`, `/skill:name`, Ctrl+V | A file or a skill of the agent; an image (max 20 MB, 4 in a message) |
| `!command`, `!!command` | Runs where the agent works. With `!!`, the model does not see it ([more](ext/README.md#command)) |
| `/tree`, double Esc, `/fork`, `/clone` | Goes to another branch, or copies into a new session ([more](tree/README.md)) |
| `/new`, `/resume [words]` | Makes a session with this model and folder, or goes to another one |
| `/model`, `/thinking`, `/name`, `/compact` | Changes the session for all people. Keys: Ctrl+L, Shift+Tab, or your own |
| `/acm-prune` | The model pins what is important, and the old part leaves its context ([more](ext/README.md#acm)) |
| `/council <goal>` | A council of subagents runs a project ([more](ext/README.md#council)) |
| `/cc NAME`, `/todo` | Gives a secret to `bash`; hides the step list ([more](ext/README.md)) |

Agents can work on [remote machines](machines/README.md). The GitHub Codespace runs only while an agent uses it.

An agent can edit guarded code only after its TLA+ spec passes ([more](tla-gate/README.md)). Other pi actions show "Not in
pi-roam yet". Chat messages show here, but you send them on the web page.

## Limits

- **Share view access only with people that you trust.** With a hand-made request, a person who may only read can cut
  all clients of that session. Its secrets are then lost. This is a fault of Roam.
- **Enter runs a `!command` only if its `!` was on the screen.** The editor shows 30 % of the window, and 5 lines at least.
  If the `!` is above them, nothing runs and your text stays. Press Up until you see the `!`, then Enter.
- **A late Stop can stop a newer run,** because Roam's stop does not name a run.
- **Another client moves the session:** the terminal ends, and prints the text of your editor.
- **Lost connection:** found in 45 s. The terminal attaches again. It never sends a message again by itself.
- **A message that Roam did not confirm** comes back to the editor. The first Enter warns; the next Enter sends it. If you
  delete it and Roam has it later, the terminal takes it from there, and only a notice has its words.
- **Each call to Roam waits 45 s at most.** `/model` can wait so long for the list. A change of the session is some calls.
  After "result unknown", look in `/resume`.
- **An image goes as a path, in words,** if pi needs more than 2 s to write it. Over ssh, the clipboard is not yours.
- **An extension of pi** in the terminal can start programs and use the network. Its model calls through pi are blocked.

Tests: `make test`, `make demo` (tmux), `make page` (Firefox and tmux), `make install-check`, `make model` (TLA+). After an
update of pi, run `make demo`: for the history of Up, the terminal replaces an internal method of pi (`addMessageToChat`).
