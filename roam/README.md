# pi-roam-tui
pi's terminal screen on a session of Roam. Roam does the work; this program shows it and sends what you type.

```
  pi's screen  ── prompt, steer, stop, move ──▶  Roam server  ◀──▶  web page
  (unchanged)  ◀── entries, live text ─────────  (session)
```

## Start

You need [mise](https://mise.jdx.dev); it gets Node 26 for this folder only. A server on another machine needs `wss://`.

```
make install
export PI_ROAM_TOKEN=<your Roam token>
mise x node@26 -- node tui/bin/pi-roam-tui.mjs --url wss://<server>/chord \
  --extension ext/terminal/omp.ts --extension ext/terminal/cc.ts --extension ext/terminal/shell.ts
```
The 3 parts need the plugin [ext](ext/README.md) on the server. The program shows your sessions and asks for a number. `--session <id>` goes to it at once; the exit prints the id.

## What works

- The active branch, live, with the prompts and the chat of other people and the answers of the agent.
- Enter sends. After an answer, the editor can show your likely next message in grey ([`prediction`](ext/README.md)): Tab or Right takes it. In a run, Enter steers, Alt+Enter queues and Esc stops the run on Roam. `/quit` closes only the terminal.
- [`!command`](ext/README.md) runs a command where the agent works, not on this machine, and the model sees the output. `!!command`: the model does not. Esc stops it.
- `/resume [words]` goes to another session (1 match: at once). `/new` makes one with the model and folder of this one; from a private session it is private. The run here goes on.
- With the [plugin](tree/README.md): `/tree` shows all branches; a select stops a run and moves the session for all clients. Then pi's question "Summarize branch?" comes: see [the summary](tree/README.md#the-summary-of-the-branch-that-you-leave). `/clone` copies what the model gets of this branch into a new session, `/fork` only up to a prompt. The old one stays as it is.
- A second plugin, [tla-gate](tla-gate/README.md): an agent can edit guarded code only after its TLA+ spec passes. It works without this terminal too.
- The footer is live, but its folder is not real. `--pi-dir ~/.pi/agent` takes your keys and `hideThinkingBlock` from your own pi, and nothing else. `/model [words]` (Ctrl+L), `/thinking`, Shift+Tab, `/name` and `/compact` change the session for all people. With a removed model, use `/model` before `/new`, `/fork` or `/clone`.
- `--extension <file>`, also more than 1 time, runs an extension of pi here. Tested: `footer.ts` and `tmux-attention.ts` of this repo. Another one is your risk: it can start programs and use the network. A model call through pi is blocked and counted. pi-roam keeps its own editor, so `footer.ts` can miss the folder, branch, session name, tok/s and `@` search. tmux gets "running" and "done" for the runs of all people, and keeps its last state in a lost connection and after `kill -9`. pi's `tla-gate.ts` blocks nothing here: the tools run on Roam.
  A text that an extension sends goes to Roam as your prompt, but not while the session changes or without a connection. Its own messages, entries and pictures do not go.
- `/` lists the commands. `@` lists the files and skills of the agent, never files of this machine: the model gets the text of a name that you select. A name that you type or change is plain words. `/skill:name` sends a skill. Other actions show "Not in pi-roam yet", or the right that you do not have. Send chat messages on the web page.
- Ctrl+V pastes an image (max 20 MB, 4 in a message). It goes to Roam at once, and the text gets `@image 1`. Enter before Roam has it: a notice; the next Enter sends the text without it. The clipboard is of the machine that runs this program, so over ssh it is not yours.

## Good to know

- **Another client moves the session:** the program ends. In a lost connection it stays, and shows the new branch.
- **Alt+Up** takes your queued messages, and those that a Stop took out of the queue, back to the editor: also those from the web page. A message of an extension stays on Roam. If Roam does not answer, the program keeps a copy, and prints it if you quit. If no list of Roam has the message then, it comes to the editor with a warning. If Roam lists it later, the program takes it from there, so it does not come 2 times. After a new start the program does not know this, and it can come again.
- **Lost connection:** found in 45 s. The program attaches again, and ends only if Roam refuses you. Menus close; the editor text stays. After a command without an answer, a notice tells you to look if Roam did it.
- **Messages that Roam did not confirm** come back before your draft. They can still come late: look first. The first Enter shows a notice; the next Enter sends them. Before that, you cannot change the session.
- **Compaction:** the screen keeps all messages; the model gets a summary. Without a run, Esc cancels it for all, also one of another person. The percent in the footer is old until the next answer.
- **While the session changes,** no text goes to Roam. It waits in the editor, and you send it with Enter. Esc still stops the run of the old session.
  Each call that Roam does not answer ends after 45 s, and a change is some calls, one after the other: the sum can be longer. Then you stay here, and `/resume` shows a session that came late. A command that you type after such a text is a part of it, so it goes to the model.

Tests: `make test`, `make demo` (private tmux) and `make page` (Firefox). After an update of pi, `make test` names each new action without a rule in `tui/src/deny.mjs`.
