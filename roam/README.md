# pi-roam-tui

pi's terminal screen on a session of Roam. Roam does the work; this program shows it and sends what you type.

```
  ┌──────────────┐  prompt, steer, stop   ┌─────────────┐
  │ pi's screen  │ ─────────────────────▶ │ Roam server │ ◀──▶ web page
  │ (unchanged)  │ ◀───────────────────── │ (session)   │
  └──────────────┘   entries, live text   └─────────────┘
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

- The main conversation, live, with the prompts of other people and the answers of the agent.
- Enter sends. In a run, Enter steers, Alt+Enter queues and Esc stops the run on Roam.
- `/tree` shows the conversation. A move to another branch comes in slice 2.
- `/quit` closes only the terminal. A run on Roam continues.
- All other actions show "Not in pi-roam yet" and change nothing on Roam.

## Good to know

- **Chat between people:** it does not show yet. See it on the web page.
- **Settings menu:** it can show a new value for a setting that is refused. A change is never on Roam or on disk.
- **Esc with queued messages:** Roam keeps them. Take them back on the web page.
- **Lost connection:** the program ends. It prints each message that Roam did not confirm.
- **Your own pi:** its extensions, themes, keys and models are not used. The model and cost in the footer are not real.

`make test` runs the tests and `make demo` runs the program in a private tmux. Both use a test server and a false model.
`tui/src/deny.mjs` has a rule for each action of pi's screen. After an update of pi, `make test` names those without one.
