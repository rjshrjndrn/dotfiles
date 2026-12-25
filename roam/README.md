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
mise x node@26 -- node tui/bin/pi-roam-tui.mjs --url wss://<server>/chord --session <session id>
```

## What works

- The active branch, live, with the prompts and the chat of other people and the answers of the agent.
- Enter sends. In a run, Enter steers, Alt+Enter queues and Esc stops the run on Roam. A command
  does the same with Enter and Alt+Enter. `/quit` closes only the terminal.
- `/tree` shows all branches. A select stops a run and moves the session for all clients (needs the [plugin](tree/README.md)).
- The footer shows Roam's model, level, context window and session name, live.
- `/model` (Ctrl+L), `/thinking`, Shift+Tab, `/name` and `/compact` change the session for all people.
  `/model <words>` with 1 match sets that model at once, without a question.
- Other actions show "Not in pi-roam yet", or the right that you do not have. Send chat messages on the web page.

## Good to know

- **Other branches:** a run or withdrawn messages there give a notice here. The web page shows no notice.
- **Another client moves the session:** the program ends. In a lost connection it stays, and shows the new branch.
- **Esc with queued messages:** Roam keeps them; take them back on the web page. A Stop during an attach can hide some.
- **Lost connection:** found in 45 s. The program attaches again, and ends only if Roam refuses you. Menus close; the editor text stays.
- **Messages that Roam did not confirm** come back before your draft. The first Enter shows a notice; the next Enter sends them.
  They can still come late: look first. At an attach, a notice shows the messages that wait on Roam; do not send them again.
- **Compaction:** a notice tells its start and end, but not an end in a lost connection. The screen keeps all messages;
  the model gets a summary. The percent in the footer stays old until the next answer.
- **A command in a lost connection:** a notice after the new attach tells you to look if Roam did it.
- **Not real:** the folder in the footer. Your own pi's files are not used.

Tests: `make test`, `make demo` (private tmux) and `make page` (Firefox). After an update of pi, `make test` names each new action without a rule in `tui/src/deny.mjs`.
