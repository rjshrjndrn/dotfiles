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
| Up gives only the texts of a person | Else, after a new attach, Up gives the ask of `acm`, and Enter sends it | Ask |

## Choices for the agent

To turn a port of `ext` off, delete its line in `ext/worker.ts` and run `pi-roam apply`.

| Choice | Why | Reverse |
|---|---|---|
| `acm` keeps the context small | [Its own list](#choices-for-acm) | Delete its line |
| `sec`: a stop of the worker loses the values, and `$SEC_` commands are then blocked | An empty secret can do damage | Ask |
| `sec` promises only the exact value and the forms in [its list](ext/README.md#sec) | No cleaner can know each form | Use tokens |
| `lsp`: 3 servers, and only the edited file | Your library blocks the worker and gave a false "clean" | Ask |
| `todo` runs alone in its round | Only a good result may change the list | Ask |
| `skill-filter` hides all skills, as your file says | The agent finds them with `skill_search` | Name skills in `skill-filter.json` |
| `web_fetch` gives text, not Markdown | It needs no library and no key | Use exa or tinyfish |
| caveman and ponytail are 1 fixed text, level `full` | Roam runs no code of a pi package | Edit `~/.config/pi/AGENTS.md` |
| `tla-gate` is a link to this repo | A copy gets old, and you do not see it | [The policy](tla-gate/README.md#second-way-roam-does-not-work-without-the-gate) |
| `tla-gate` blocks edits on another machine | It cannot read the config there | Remove the plugin |
| Roam stops the GitHub Codespace 10 minutes after its last agent ends | It has a monthly quota, and Roam's connection keeps it on | [machines](machines/README.md) |
| An agent starts the Codespace with `roam-codespace up`; Roam does not | The first command fails while the machine starts | Ask |

### Choices for `acm`

[The pictures](ext/README.md#one-request) show how it works.

| Choice | Why | Reverse |
|---|---|---|
| It asks at 40 % of the window, as in pi | The model keeps what it needs, before Roam's own compaction | `autoPrunePercent` in `acm.json`; `0` = no ask |
| A second ask for the same question comes only after a cut that went below 40 %: a slide, or a compaction of Roam | A long run needs more than 1 ask, but a cut that does not help must not start a loop | Ask |
| An answer without a count of its tokens brings no ask | Else each question would bring one | Ask |
| `/acm-prune` is a message, not a command | It works on both screens without new code there | Ask |
| Before the slide, the model must call `acm_map` and pin something. A failed `acm_map` does not count. All 3 calls can be in 1 answer | Else the old part leaves without a pin. pi has the same rule for 1 answer | Ask |
| A pinned result of 10,000 characters or more shows its first 1000, as in pi | The line after it tells the model how to read the rest | Ask |
| `acm_slide` says "requested", not "done" | Roam puts the slide into the session later, or drops it | Ask |
| If 30 minutes and 10 questions remove nothing, the result gives a number that does, if there is one | In a short run, pi gives up here | Ask |
| Your newest questions stay after a cut, up to 5. pi does not do this | Without them, the model can lose its task | Ask |
| Roam's compaction stays on. A slide keeps its newest 2 summaries | It is the safety net if the model ignores the ask | Ask |
| As in pi, the number of your questions makes a result old, not the number of rounds | Each change of old text costs the cache of the provider | Ask |
| Old thinking stays for a model of OpenAI Responses | The provider refuses a call without its thinking | Ask |
| `acm_recall` reads the sessions each time, without an index | An index is a second copy of your secrets. 20,000 entries need 0.1 s | Ask |
| `acm_recall` searches each session of this Roam | You decided this. `bash` on that machine can read the files too | Ask |
| With more than 50 other sessions, the answer of `acm_recall` tells how many it searched | Else "No match" looks like "we never decided that" | Ask |
| `acm_recall` can show an old secret that this session does not know | The screens show that entry too | Ask |
| Each old pi file of the folder, for 3 s at most | A limit of 50 files would hide the older ones | Ask |
| Notes are in pi's own file, only on the server's machine | Your notes are there on day 1, and pi sees the new ones | Ask |
| Notes have their own 3 places in the answer of `acm_recall` | In 1 list with the messages, old notes would lose against new text | Ask |
| Garbage collection keeps a note until its end date. This is new in pi too | It deleted the notes of a removed worktree, and a note with the same first 20 words as a newer one | Revert the commit "keep notes at garbage collection" |
| `acm_forget` deletes only by `ids`; a `query` only lists | 1 equal word is a match, so a query could delete too much | Ask |
| A `/fork` copy gets the pins and the questions as text | A copy has new numbers, so a pin would show another entry | Ask |
| 4 of the 8 tools are direct, the others work from a script | A direct tool costs tokens in each request | Ask |
| `keepMessages`, `acm_collect_garbage` and the file `acm-prune.md` stay | They have tests, and pi has the first 2 | Delete them |
| After a fault, the request has no pins, stubs or notes, and the model must tell you | The run goes on, and you know why the model forgot something | Ask |

**6 of your pi files changed,** and the tests of the last 3. pi works as before, with 2 repairs.

- `tla-gate-lib/config.ts`: Node can load it now, and it has a new option that pi does not use. Roam needs this file.
- `sec-lib/redact.ts`: a new function that pi does not call, and a true comment. Roam needs it.
- `__tests__/tla-gate-parents.test.ts`: the test of that option.
- `acm-lib/repo-store.ts`: garbage collection keeps your notes, in pi too.
- `acm-lib/session-search.ts`: the search text of `acm_recall` does not go through a shell now, in pi too.
- `acm-lib/project-memory-bridge.ts`: a new function that lists all notes. pi does not call it. Roam needs it.

## What you lost against pi

| Of yours | On Roam |
|---|---|
| `acm` | [A list](#acm-left-out-and-new-names) |
| `sec` | The values, at each stop of the worker |
| `omp`: `lsp` | No `lsp_*` tools, no errors in other files, 10 servers less |
| `omp`: `/btw`, `graphic-render` | Absent |
| `omp`: `intent`, `todo`, `compact-row`, `prediction` | They work. The web page shows them only as plain calls and text |
| `footer` | It can miss the folder, branch, session name and tok/s. No `@` search of its own |
| `tmux-attention`, `tla-gate`, `skill-filter` | They work |
| `adhoc-commands` (`/task-log`, `/handover`) | Absent: they call a model with your key |
| `adhoc-commands`: `/council` | A prompt file: [link it](ext/README.md#council). Your message shows its whole text |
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

### `acm`: left out, and new names

The same ability has another name for 3 tools:

- `acm_read` is `acm_recall` with `id`.
- `acm_status` is the first line of `acm_map`.
- `acm_compact_messages` is `acm_clear` with `messages: true`.

These are absent. Ask if you want one:

- `acm_graph_status`, the history of a file at an edit, and the store of tool events.
- The automatic pin when the model reads a cleared file a second time.
- The status line and the notices. `acm_map` has the numbers.
- The `[cached: path]` files. `acm_recall` reads the store of Roam.
- The part of a long output that Roam did not store.
- Notes on another machine.
- `acm_forget` with `query` and `confirm`.

## Your steps

1. **Merge the branch `pi-roam`,** then follow [README.md](README.md). Your trial server runs from the worktree of that
   branch: stop the server before you remove the worktree. Its sessions stay in `~/roam-trial`.
2. **The trial's OpenTunnel link:** only Roam's sign-in protects it, not Authelia. Stop it if you do not need it.
3. **Packages and MCP:** [6 steps](ext/README.md#your-pi-packages-and-mcp-servers), the least risk first. They have the
   skill links, the `AGENTS.md` text, the MCP file, and the sign-in for exa and tinyfish.
4. **Your own skills:** Roam does not read `~/.pi/agent/skills`. Link each one into `~/.agents/skills`.
5. **Your own rules:** Roam does not read `SYSTEM.md` and `APPEND_SYSTEM.md`. Copy the parts that you want into
   `~/.config/pi/AGENTS.md`. Prompt files go to `~/.config/pi/prompts`.
6. **On each machine where an agent works:** [install `mise` and the 3 language servers](ext/README.md#lsp), and
   link [`/acm-prune`](ext/README.md#use) and [`/council`](ext/README.md#council).
7. **In each repo with a TLA guard:** add [the gate line](tla-gate/README.md#install-and-remove) to its `AGENTS.md`.

## Runs that need a real model or a real person

- **A real model:** does it write the field `i`, call `acm_recall` and `skill_search`, and obey the gate line? Are the grey
  text and the summary useful? Is the cost in the footer right? Does a real provider error show its reason?
- **`acm` with a real model:** does it obey the ask? What does a slide cost in the cache of the provider? Does a model of
  OpenAI Responses work, with its old thinking? Does a session of 600 entries or more work well?
- **`acm` on a phone:** nobody looked at the web page at that width.
- **Sign-in:** a provider, exa, tinyfish, and each of your MCP servers.
- **The network:** `wss://` through a proxy, a laptop that sleeps, a slow link.
- **Other machines:** macOS; a session on another machine with `tla-gate`, `skill-filter` and `sec`.
- **Images:** your real clipboard, a model without image input, and `graphic-render`.
- **Size:** a large TypeScript project, a very large folder for `@`, a list of 600 sessions, archived sessions.
- **The gate:** your spec with 55 million states; `tlc_check` stops at 300 s. The policy, which needs your `sudo`.
- **Faults:** a server crash during a copy, a terminal that closes during a summary.
- **Your tmux:** your real `pi-tmux.sh` with `tmux-attention.ts`.

- **A harmful web page:** a pin of it can imitate a `[user]` part, so the model can read it as your text. This is also
  true in a `/fork` copy.
- **2 tests that failed 1 time,** without a known reason, under load:
  - `acm.test.ts`, "5,000 entries": `hold 9: not bound yet` directly after the kill of a worker.
  - `demo.sh`: double Esc and the list of prompts.

## Open questions

1. **Do you share a session with others?** If yes, read the first limit in the README. The fault is in Roam.
2. **Do we report 3 faults to the makers of Roam?** 1 is that fault. The others: a Stop names no run, and a first
   request can have no skill list.
3. **Must the first Python edit have a check?** Add `python@3.12` to `settings.json`. The server then asks that Python,
   not yours, for its packages.
4. **Do you want the better `sec` cleaner in pi too?** It is 1 line in `redact.ts`.
5. **Which lost part do you miss most?** `/btw` and `lsp_*` are the largest.
