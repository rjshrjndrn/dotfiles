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

- The active branch, live, with the prompts of other people and the answers of the agent.
- Enter sends. In a run, Enter steers, Alt+Enter queues and Esc stops the run on Roam.
- `/tree` shows all branches. A select stops a run and moves the session for all clients (needs the [plugin](tree/README.md)).
- `/quit` closes only the terminal. A run on Roam continues.
- Other actions show "Not in pi-roam yet", or the right that you do not have. Chat between people is only on the web page.

## Good to know

- **Other branches:** a run or withdrawn messages there give a notice here. The web page shows no notice.
- **Another client moves the session:** the program ends. In a lost connection it stays, and shows the new branch.
- **Esc with queued messages:** Roam keeps them; take them back on the web page. A Stop during an attach can hide some.
- **Lost connection:** found in 45 s (90 s if the clock was set back). The program attaches again by itself, and ends only
  if Roam refuses you. Open menus close; the text in the editor stays. A server restart keeps your token.
- **Messages that Roam did not confirm:** they come back as 1 text, before your draft. The first Enter sends nothing and
  shows a notice; the next Enter sends all of it. They can still come late: look first, or Roam can have them 2 times.
- **Queue notice:** at an attach, it shows the messages that wait on Roam. Do not send them again.
- **Not real:** the model and cost in the footer, and a new value of a refused setting. Your own pi's files are not used.

Tests: `make test`, `make demo` (private tmux) and `make page` (Firefox). After an update of pi, `make test` names each new action without a rule in `tui/src/deny.mjs`.
