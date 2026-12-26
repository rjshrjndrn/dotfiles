# Decisions for you to check

Only choices that you can feel, or may want to reverse. [README.md](README.md) tells how to install and use the system.
"Ask" means that the reverse needs new code.

## What you have

- Pi Roam does the work and keeps the sessions. We did not change it.
- pi's own screen shows a session of Roam, together with the web page and other terminals.
- 3 plugins: `tree` (branches, copies, summaries), `tla-gate` (your rule), `ext` (your other extensions).
- The tests used a false model on a test server. No real model ran, and no provider login.

## Choices in the terminal

| Choice | Why | Reverse |
|---|---|---|
| An extension loads only if you name it with `--extension` | An extension can send session text to a network | Ask |
| An extension cannot replace the editor | The editor stops a double send | Ask |
| A message that Roam did not confirm is never sent again by itself | It could run 2 times | Ask |
| The terminal ends when another client moves the session | A redraw in place costs more than a new start | Ask |
| A select in `/tree` during a run stops the run first | A later stop hides messages that wait | Ask |
| The question about a summary comes after the move | You never wait for the model | Ask |
| Alt+Up also takes your messages from the web page | "Yours" is the person, as on Roam's page | Ask |
| `/model` is a plain list | pi's list connects to the real providers | Ask |
| `/settings` is refused; `--pi-dir` gives your keys | pi's menu shows a success for a value that Roam refuses | Ask |
| `/resume` cannot delete or rename | pi's delete shows a success, but Roam keeps the session | Ask |
| `/new` takes the model and folder of this session | Roam's defaults can give no model | Ask |
| `/new` in a private session makes a private one | You cannot take a leak back | Ask |
| A crash during a copy can leave an empty session | Faulty delete code could remove a real one | Ask |
| `!command` output after a Stop is only on your screen until the next prompt | The model gets it with that prompt | Ask |
| A message that starts with `!` gets `message: ` before it when it comes back | Enter must not run it by accident | Ask |
| Grey text never starts with `!` or `/` | Tab and Enter would run a command that the model wrote | Ask |

## Choices for the agent

To turn a port of `ext` off, delete its line in `ext/worker.ts` and run `pi-roam apply`.

| Choice | Why | Reverse |
|---|---|---|
| `acm`: only the short view of large results, and `acm_read` | It stores nothing, so nothing can be lost | Ask for the clear at 40 % or the pins |
| `sec`: a stop of the worker loses the values, and `$SEC_` commands are then blocked | An empty secret can do damage | Ask |
| `sec` promises only the exact value and the forms in [its list](ext/README.md#sec) | No cleaner can know each form | Use tokens |
| `lsp`: 3 servers, and only the edited file | Your library blocks the worker and gave a false "clean" | Ask |
| `todo` runs alone in its round | Only a good result may change the list | Ask |
| `skill-filter` hides all skills, as your file says | The agent finds them with `skill_search` | Name skills in `skill-filter.json` |
| `web_fetch` gives text, not Markdown | It needs no library and no key | Use exa or tinyfish |
| caveman and ponytail are 1 fixed text, level `full` | Roam runs no code of a pi package | Edit `~/.config/pi/AGENTS.md` |
| `tla-gate` is a link to this repo | A copy gets old, and you do not see it | [The policy](tla-gate/README.md#second-way-roam-does-not-work-without-the-gate) |
| `tla-gate` blocks edits on another machine | It cannot read the config there | Remove the plugin |

**3 of your pi files changed.** pi works as before.

- `tla-gate-lib/config.ts`: Node can load it now, and it has a new option that pi does not use. Roam needs this file.
- `sec-lib/redact.ts`: a new function that pi does not call, and a true comment. Roam needs it.
- `__tests__/tla-gate-parents.test.ts`: the test of that option.

## What you lost against pi

| Of yours | On Roam |
|---|---|
| `acm` | No pins, no notes, no clear at 40 %, no search in other sessions |
| `sec` | The values, at each stop of the worker |
| `omp`: `lsp` | No `lsp_*` tools, no errors in other files, 10 servers less |
| `omp`: `/btw`, `graphic-render` | Absent |
| `omp`: `intent`, `todo`, `compact-row`, `prediction` | They work. The web page shows them only as plain calls and text |
| `footer` | It can miss the folder, branch, session name and tok/s. No `@` search of its own |
| `tmux-attention`, `tla-gate`, `skill-filter` | They work |
| `adhoc-commands` (`/task-log`, `/handover`) | Absent: they call a model with your key |
| `subagent` | Roam's own subagents. The terminal does not show them |
| `auto-session-name` | Roam takes the first message as the name. `/name` changes it |
| `image-resize` | Roam uses the size limit of the model, not your 800 px |
| `session-switch` | `/resume`: you do it, not the agent |
| `gateway-hide`, `reload-all`, `zz-context-dump`, `pi-tap` | Not needed, or only for pi |
| pi-fetch | `web_fetch`, without Markdown |
| pi-mcp-adapter | Roam's own MCP, without `includeTools` and `headers` |
| pi-caveman, ponytail | No levels, no status |
| humanizer, diagram-design | They work. The 6 prompts of diagram-design are absent |
| `/import`, `/export`, `/share`, `/login`, `/scoped-models`, labels in `/tree` | Refused. The web page has the login |

## Your steps

1. **Merge the branch `pi-roam`,** then follow [README.md](README.md). Your trial server runs from the worktree of that
   branch: stop the server before you remove the worktree. Its sessions stay in `~/roam-trial`.
2. **The trial's OpenTunnel link:** only Roam's sign-in protects it, not Authelia. Stop it if you do not need it.
3. **Packages and MCP:** [6 steps](ext/README.md#your-pi-packages-and-mcp-servers), the least risk first. They have the
   skill links, the `AGENTS.md` text, the MCP file, and the sign-in for exa and tinyfish.
4. **Your own skills:** Roam does not read `~/.pi/agent/skills`. Link each one into `~/.agents/skills`.
5. **Your own rules:** Roam does not read `SYSTEM.md` and `APPEND_SYSTEM.md`. Copy the parts that you want into
   `~/.config/pi/AGENTS.md`. Prompt files go to `~/.config/pi/prompts`.
6. **On each machine where an agent works:** [install `mise` and the 3 language servers](ext/README.md#lsp).
7. **In each repo with a TLA guard:** add [the gate line](tla-gate/README.md#install-and-remove) to its `AGENTS.md`.

## Runs that need a real model or a real person

- **A real model:** does it write the field `i`, call `acm_read` and `skill_search`, and obey the gate line? Are the grey
  text and the summary useful? Is the cost in the footer right? Does a real provider error show its reason?
- **Sign-in:** a provider, exa, tinyfish, and each of your MCP servers.
- **The network:** `wss://` through a proxy, a laptop that sleeps, a slow link.
- **Other machines:** macOS; a session on another machine with `tla-gate`, `skill-filter` and `sec`.
- **Images:** your real clipboard, a model without image input, and `graphic-render`.
- **Size:** a large TypeScript project, a very large folder for `@`, a list of 600 sessions, archived sessions.
- **The gate:** your spec with 55 million states; `tlc_check` stops at 300 s. The policy, which needs your `sudo`.
- **Faults:** a server crash during a copy, a terminal that closes during a summary.
- **Your tmux:** your real `pi-tmux.sh` with `tmux-attention.ts`.

## Open questions

1. **Do you share a session with others?** If yes, read the first limit in the README. The fault is in Roam.
2. **Do we report 3 faults to the makers of Roam?** 1 is that fault. The others: a Stop names no run, and a first
   request can have no skill list.
3. **Do we repair the pasted `!` that is above the visible part?** pi's editor scrolls it away, and Enter runs it.
4. **Must the first Python edit have a check?** Add `python@3.12` to `settings.json`. The server then asks that Python,
   not yours, for its packages.
5. **Do you want the better `sec` cleaner in pi too?** It is 1 line in `redact.ts`.
6. **Which lost part do you miss most?** `/btw`, the clear at 40 % and `lsp_*` are the largest.
