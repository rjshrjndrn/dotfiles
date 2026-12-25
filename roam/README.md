# pi-roam-tui

pi's terminal screen on a session of Roam. Roam does the work; this program shows it and sends what you type.

```
  pi's screen  ── prompt, steer, stop, move ──▶  Roam server  ◀──▶  web page
  (unchanged)  ◀── entries, live text ─────────  (session)
```

## Start

You need [mise](https://mise.jdx.dev). It gets Node 26 for this folder and does not change your default Node.
The token comes only from the environment. A server on another machine needs `wss://`.

```
make install
export PI_ROAM_TOKEN=<your Roam token>
mise x node@26 -- node tui/bin/pi-roam-tui.mjs --url wss://<server>/chord --session <session id>
```

## What works

- The active branch, live, with the prompts of other people and the answers of the agent.
- Enter sends. In a run, Enter steers, Alt+Enter queues and Esc stops the run on Roam.
- `/tree` shows all branches. A select moves the session for all clients. An old prompt comes back to the editor.
  In a run, a select stops the run first. A move needs the plugin in [tree](tree/README.md) on the server.
- `/quit` closes only the terminal. A run on Roam continues.
- All other actions show "Not in pi-roam yet". What your rights on Roam do not permit is refused with the reason.

## Good to know

- **Other branches:** a run or withdrawn messages there give a notice here. The web page shows no notice.
- **Another client moves the session:** the program ends and says so. Start it again to see the new branch.
  After a lost connection it does not end: it shows the new branch.
- **Chat between people:** it does not show yet. See it on the web page.
- **Settings menu:** it can show a new value for a setting that is refused. A change is never on Roam or on disk.
- **Esc with queued messages:** Roam keeps them. Take them back on the web page.
- **Lost connection:** the program finds it in 45 s at most and attaches again by itself. It builds the screen again
  from Roam and keeps the text in the editor. It ends only if Roam refuses the token or the session.
- **Messages that Roam did not confirm:** they come back to the editor, and the program never sends them again by itself.
  They can still come to Roam late. If you send one again too soon, it can be there 2 times.
- **A Stop by another client while this program attaches:** the notice of withdrawn messages can miss some, until Roam
  publishes them.
- **Your own pi:** its extensions, themes, keys and models are not used. The model and cost in the footer are not real.

Tests: `make test`, `make demo` (private tmux) and `make page` (Firefox). After an update of pi, `make test` names each new action without a rule in `tui/src/deny.mjs`.
