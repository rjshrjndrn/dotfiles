# pi extensions

A plugin for Pi Roam with the pi extensions of this repository. Each port is 1 line in `worker.ts`.

| Port | You get | You lose against pi |
|---|---|---|
| `intent` | The agent says in the field `i` why each call runs | The working line does not show it. A call without `i` runs |
| `todo` | A step list for each conversation, above the input of the terminal | The web page shows it only as a call. The list goes away when its last task closes. A round with `todo` runs its calls one after the other |
| `compact-row` | 1 row for each call, in the terminal only | Nothing found |
| `skill-filter` | A short skill list in the prompt; the agent finds the others with `skill_search` | Nothing |
| `acm` | A small context: stubs, pins, a prune at 40 %, project notes, and `acm_recall` for all old text ([more](#acm)) | [The list](../decisions.md#acm-left-out-and-new-names) |
| `sec` | `/cc NAME` gives a secret to `bash` as `$SEC_NAME`; the model and all screens see `[sec:NAME]` | The value, at each stop of the worker |
| `!command` | A command of yours runs where the agent works; the model sees its output, but not with `!!` | Colours, a program that asks for input, the file with the whole output |
| `lsp` | After an edit, the errors and warnings of the edited file | The other 10 servers, errors in other files, the `lsp_*` tools |
| `web-fetch` | The tool `web_fetch`: the text of a web page | Markdown, the addresses of links, a file with the whole text |
| `prediction` | After an answer, your likely next message in grey in the editor of the terminal. Tab or Right takes it; nothing sends it | The web page shows `<next>…</next>` at the end of the answer. A guess that starts with `!` or `/` does not show, because Enter would run it |

If a port has a fault, Roam works as without that port. The reason is 1 time in the log of the worker. `sec` is stricter:
if it does not start, a command with `$SEC_` does not run.

## `todo` and `compact-row`

The rows and the list are in the terminal: `pi-roam-tui --extension <path>/roam/ext/terminal/omp.ts`.

- The list is the last good `todo` result of the present branch. It follows a move, a copy and a stop of the worker.
- `/todo` hides or shows the list, and `/todo expand` shows all its tasks. A subagent has its own
  list, which no screen shows.
- After a compaction, the model does not see the list. With `acm`, an old list of 400 characters or more is a stub for it.
  The next `todo` call gives the list again, for example `view`.

## `skill-filter`

It reads your own `pi/.pi/agent/skill-filter.json`. With no such file, all skills are hidden, as in pi. A file with a
fault gives the whole list of Roam.

In a message, `@` still offers all skills. Roam does not look in `~/.pi/agent/skills`. Link your skills into
`~/.agents/skills` on the machine of the session.

At a high load, the first request of a session can have no skill list. This is a fault of Roam, also without this
plugin. The next request has the list.

## `acm`

It keeps the context of the model small, as in pi. Old results become stubs, and the model prunes at 40 % of its window.
Your screens and the store of Roam keep the whole text, and the model can find it again.

### Use

You do nothing for the stubs, the notes or the ask at 40 %. The rest you say in plain words: "pin this decision",
"remember for this project that the tests need port 5000", "find what we decided about the retry limit".

To prune now, send `/acm-prune`:

- **Terminal:** type it in full, then Enter. `/acm` and Enter send the text `/acm` to the model.
- **Web page:** press Send, or Enter 2 times. To see it in the list of `/`, make this link on each machine where an agent
  works:

```sh
mkdir -p ~/.config/pi/prompts && ln -s <path>/roam/ext/prompts/acm-prune.md ~/.config/pi/prompts/
```

### The 8 tools

The model calls the first 4 directly. It calls the others from a script (`codemode`), so they cost no tokens in each
request.

| Tool | It does |
|---|---|
| `acm_recall` | Finds old text by key words, or reads 1 message or 1 note |
| `acm_map` | Shows the size of the context, and each message with its number |
| `acm_pin` | Pins messages, so that they stay after a slide, or unpins them |
| `acm_slide` | Takes the old part of the session out of the context |
| `acm_clear` | Makes stubs of large results now. With `messages: true`, also of old messages |
| `acm_save_memory` | Saves a project note, for pi too. `ttlDays` gives it an end |
| `acm_forget` | Lists entries of the project notes for a `query`. Deletes them by `ids`, with `confirm: true` |
| `acm_collect_garbage` | Counts old data in the file of the notes. Deletes it with `apply: true` |

### One request

![Flow of 1 request in 5 steps. acm reads the new entries, adds the project notes 1 time, and looks at each message. In front it puts its note, the pins and the carried texts. After a fault, the model gets the messages of Roam and 1 line about the fault.](../docs/acm-request.svg)

![Decision for 1 message in 8 questions. A cleared or old result becomes a stub if the stub is shorter. A pin never becomes a stub. A very large result shows its first 1000 characters. All other messages stay whole.](../docs/acm-message.svg)

### The prune

![When acm asks. An answer in the main conversation reaches 40 % of the window, and no ask is there for it: the ask comes at the end of the round. The picture also has a Stop, an ignored ask, a fault, /acm-prune and the second ask.](../docs/acm-ask.svg)

![The prune: acm_map, acm_pin, acm_slide. The picture also has a refused slide, a slide that removes nothing, a Stop before the slide is there, and a slide that Roam drops. The run goes on after each of them.](../docs/acm-slide.svg)

### `acm_recall`

![Search with a query. acm reads this branch, the Roam sessions, the old pi sessions and the project notes, then takes the best 5 messages and 3 notes. The answer has a line for each source that was not readable or not read to its end.](../docs/acm-recall-search.svg)

![Read by id or note. The text comes from 1 of the 4 sources, without the known secrets. A pattern gives the places that have it, and an offset gives the next part. Each source has its own error.](../docs/acm-recall-read.svg)

### Numbers that you can change

They are in `pi/.pi/agent/extensions/acm.json`. pi reads the same file. After a change, run `pi-roam restart`. With a wrong
value, `acm` does not start, and the log of the worker has the reason.

| Name | Now | Meaning |
|---|---|---|
| `autoPrunePercent` | 40 | The part of the window at which `acm` asks. `0`: no automatic ask |
| `cacheTools` | `web_fetch`, `bash`, `read` | The tools with a short view of a very large result |
| `cacheMinChars` | 10000 | A result of this length or more is very large |
| `previewChars` | 1000 | The length of its start in the request. It must be less than `cacheMinChars` |
| `clearMinChars` | 400, not in the file | An old result that is shorter stays whole |
| `ephemeralTools` | `acm_map` | Tools whose old results become 1 line without key words |

### On your screens

| | Terminal | Web page |
|---|---|---|
| The ask | Your own message, 19 rows, not folded, as in pi | From "Someone", folded |
| The note of a slide | Your own message | From "Someone" |
| A pin, a clear, the saved notes | Nothing | An empty gap of 16 pixels |
| `acm_map` | 1 row for each message, not folded | A call |

- In the terminal, `/fork` and `/tree` list each ask and each slide note as a message of yours. If you select a slide note
  in `/fork`, its text goes to the editor. Do not send it.
- After a start, a new attach or a `/tree`, Up gives only the texts of a person, also those from the web page.
  `/acm-prune` is one of them: Up and Enter start a prune again.

### Limits

**What can get lost or become visible**

- **A person who may write in 1 session can ask the agent about each session of this Roam.** No port checks the person.
- **`acm_recall` hides only the secrets that this session knows now.** It can show an old secret from another session or
  from a pi file. After a stop of the worker, it can also show a secret of this session, until you give the value again.
- `bash` and `read` give 2000 lines or 50 KB at most, if you did not change this in Roam. Roam does not store the rest,
  so `acm_recall` cannot find it.
- A session that you removed is gone, also for `acm_recall`.
- After a cut, only your newest 5 questions stay, with 8000 characters together. The newest one always stays. Pin an
  older or longer one that is important.
- The files of the sessions are private to Roam. A new Roam can change them. Then only the search in the present branch and
  in the other 2 sources works.

**Context and cost**

- A pin costs its tokens in each request. Images of pins and of carried questions are in each request too.
- A pinned result of 10,000 characters or more shows its first 1000 and the line to read the rest, as in pi.
- After a compaction that went below 40 %, an ask can come again in the same run.
- If a compaction or a handoff comes while an ask waits, the ask comes after it, in a small context. The next ask then
  needs a new cut or a new question.
- If the model slides in the same answer that reaches 40 %, 1 ask comes that is not necessary.
- The model can call `acm_map`, `acm_pin` and `acm_slide` in 1 answer, as in pi. Then it pins before it sees the map.
- Roam counts a new result at its full size. Thus 1 turn with many large results can still start a compaction.
- In a long run after 1 question, old results stay whole until a slide.
- These never show only their start: a result with an image or with 2 or more texts, and a result of `codemode`.
- `acm_clear` with `ids` also counts a text that stays whole because it is shorter than its stub.
- If `/tree` refuses after a Stop, send a message first. A slide waits for its place, also after a restart.

**`acm_recall`**

- It searches this session and the newest 50 others. If there are more, the answer says `Older sessions: the newest 50 of
  <N> searched.` The model can still read an older one by its name and a number.
- If a text has a hidden secret, the `offset` in its stub can skip some characters. A `pattern` finds them.
- pi has 1 folder for the sessions of `/a/b-c` and `/a/b/c`, so the hits of both come. It does not read another
  `sessionDir` of pi.
- It does not search the list of tool events that pi keeps in the file of the notes.

**A copy with `/fork`**

- The pins and the carried texts that the copy needs are 1 message of yours. Each part starts with a line such as
  `[user]`. The name of the person is not in it.
- Cleared results are whole again.
- The numbers of the entries are new. If the model uses a number from its own older text, it gets another entry.

**Project notes**

- They work only for a folder on the machine of the Roam server, in a git repository. They are in pi's own file,
  `.pi/memory.db`.
- A session keeps the notes of its start. A new note shows in the next session, and `acm_recall` finds it at once.
- An expired note stays until a garbage collection.
- While another program locks the file, each request of a session without its notes, and each search, can wait some
  seconds.

## `/council`

`/council <goal>` runs a project with subagents: a project manager, workers, a critic and a documenter. First the agent
shows you a plan, and it waits for your "go". It works on the web page and in the terminal. Make this link on each
machine where an agent works:

```sh
mkdir -p ~/.config/pi/prompts && ln -s <path>/roam/ext/prompts/council.md ~/.config/pi/prompts/
```

- Your message shows the whole text of the council, about 1000 words, not only `/council <goal>` as in pi.
- Roam joins the lines of a goal into 1 line, and removes quotes around words. If the format is important, put the goal in
  a file and name the file.
- The council uses the models of pi. If your model provider in Roam does not offer them, the agent uses its own model.
- The documenter needs the skills `diagram-design` and `humanizer` ([step 1](#your-pi-packages-and-mcp-servers)).

## `sec`

Start the terminal with `--extension <path>/roam/ext/terminal/cc.ts`.

- `/cc NAME` asks for the value, `/cc -d NAME` removes it, `/cc` shows the names. You need the right of an editor.
- **Never write a value after the name,** and never type `/cc` on the web page or in a terminal without this extension.
  There it is a message to the model, and Roam lets no plugin refuse it. If you did it, make a new secret at its source.
- The value is only in the memory of the worker. Roam stops an idle worker after 5 minutes. Then a command with the name
  is blocked: "secret NAME lost: /cc NAME". Give the value again.
- After `/cc -d NAME`, and in a copy of the session, such a command is blocked too.
- A value has 6 characters to 5000 bytes. The prompt removes the ends of lines from a paste. Give a key of more than 1
  line with `\n` in place of each line end.
- After `/cc` with a large key, the worker does nothing else for 1 to 2 seconds.
- Use the name in the command itself. In a script file, the name is empty.

**What it hides, as `[sec:NAME]`.** It promises only this list:

- The exact value.
- Its JSON, URL, hex and base64 form, in 1 piece.
- Each part of 8 or more characters from `A-Z a-z 0-9 . _ ~ + / = -`, with the same forms. Any of its characters can be
  in URL form, 1 or 2 times (`%2F`, `%2f`, `%252F`). A value with only these characters is 1 such part.
- The same for the text that 1 or 2 decodes of the value give, if it has 8 or more characters: backslash escapes (`\n`,
  `\t`, `\r`, `\\`, `\/`, `\"`, `\u0040`) and URL codes (`%40`, `+` as a space). Thus each line of 8 or more characters of
  a key with `\n` is hidden when a program prints real lines.

Such a part is hidden everywhere. Thus, while a PEM key is a secret, `-----BEGIN`, `-----END` and `KEY-----` of other PEM
text show as `[sec:NAME]` too. If a secret is a JSON key or a URL, its ordinary words of 8 or more characters are hidden
too, such as `project_id` and the name of the host.

A `+` in a value is read as a space too: `user+name` also hides the text `user name`, and `first.last+tag@example.com`
also hides `first.last`.

**What it does not hide.** This list is not complete: no cleaner can know each form. Use tokens, and do not let the agent
print a secret.

- A changed value: cut, reversed, a hash.
- A shorter part in another form. `set -x` or `printf %q` shows `pa ss"word` almost as it is. `/cc` then tells how many
  characters this is.
- Hex or base64 that a program breaks into lines: `xxd -p` above 30 bytes, `base64` above 57.
- A shorter part of the decoded text: of the password `Xq9%40secretword` in a URL, a program can show `Xq9@`.
- The text that 3 or more decodes of the value give.
- A URL form that is made 3 or more times, and a `+`, `/` or `=` in another code: `\/` or `\u003d` in JSON (PHP, Gson,
  Ruby), `&#43;` in HTML (Go), `\=` in a properties file (Java).
- A file with the value, after a stop of the worker. Do not write a value to a file.
- A file that you add with `@`, and a terminal pane. They do not go through `bash`.
- The value from the command. A command can send it over the network.
- A command that lives longer than the worker. If the worker is killed, its command can go on, with the value in its
  environment. Other programs of the same user can read it there.
- A session on another machine. The value goes to the Roam service there. If a value has characters that are not ASCII,
  a part of it can show in the live output.

**What changes while a session has a secret:** the end of the live output can come late, and a large result has no file
with the full output. Large secrets make output slow: with 3 keys of 5000 bytes, 1 MB takes about 4 seconds.
Also with 1 short secret, 10 MB of output with many `%` takes about 5 seconds.

## `!command`

Start the terminal with `--extension <path>/roam/ext/terminal/shell.ts`. Without it, the terminal runs nothing and tells
you this option. You need the right of an editor.

- The command runs in the folder of the agent, with its rights. On the screen, the output comes live.
- The web page shows a command at its end, as a message of "Someone". It does not show `!!command`.
- 1 Esc stops 1 thing, in this order: the command, a compaction, the run, the call for a branch summary. An Esc less than
  1 second after the end of the command stops none of the others.
- A command during the call for a branch summary ends that call, as a message does.
- In a run, the entry waits for the end of the present tool call. **After a Stop, only the screen of the person who ran the
  command shows its output.** The model and the other clients get it with your next prompt.
- After `/tree` during a command, its output stays on the branch where it started. `/fork`, `/new` and `/resume` stop it.
- A lost connection stops the command. The terminal never runs it again: look at what it did.
- The session keeps the last 50 KB or 2000 lines, also of `!!command`. Each terminal on the session shows both.
- `$SEC_NAME` works as in `bash`, and the value is hidden. A value that you type in the command itself runs as typed, but the
  session has `[sec:NAME]` in its place. This is only for a value that you gave to `/cc` before; others stay in the session.
- `@` names and images cannot be in a command.
- **Enter runs only a text whose `!` was on the screen.** If the editor scrolled it away, a notice tells you to press Up.
  This is also true for Enter in the same input as a paste. When you see the `!`, Enter runs the whole text.
- A message that starts with `!` has `message: ` before it here, also after Alt+Up, `/fork`, `/tree` or a lost
  connection. The same for a large paste: it shows as `[paste #1 +14 lines]`, and it goes to the agent.

## `lsp`

After a good `edit` or `write`, the result has what the language servers find in that file:

```
[lsp] typescript: b.ts: 1 errors, 0 warnings (view of other files can be old; the project's check decides)
2:14 error Type 'string' is not assignable to type 'number'. (2322)
```

- **TypeScript, JavaScript and Python only**: `typescript`, `basedpyright` and `ruff` from `lsp.servers` in
  `pi/.pi/agent/settings.json`. Of its endings, the port uses only the ones of code: `.ts` `.mts` `.cts` `.tsx` `.js`
  `.mjs` `.cjs` `.jsx` `.py` `.pyi`. A `.rules` or `.pac` file has no line.
- **It speaks of the edited file.** The servers know of a change by `edit` and `write`. They do not see a change by
  `bash`, by another program, or a delete. Then "no finding" can be wrong, and an error too. The check of your project
  decides.
- **`not checked (<reason>)`** means that no server answered. No `[lsp]` line means that the file has no server.
- An edit waits 2 seconds at most, or 5 seconds if it starts the server. A server that is there but does not
  answer costs 2 seconds for each edit. The port does not end it, because it can be only slow.
- **At most 4 servers for each worker.** A new one ends the one with the oldest last use, also one that still
  starts. If an edit waits for each of them, the port says `not checked (4 servers are busy)`. A `tsc` needs about 70 MB,
  a Python root about 425 MB. They end with the worker.
  After a reload of the plugin, the old servers can be there for 0.5 seconds more.
- **`mise` starts the servers without its config files.** A `mise.toml` of a repo can run a command, and an edit must not
  do that. The port adds `--no-config` if the `args` in `settings.json` do not have it. A server thus does not get the
  `[env]` of the repo: it does not find a virtual environment that only `mise` sets.
- **`tsc` needs Node, and `mise` then does not know yours.** Keep `"node@24"` before `"npm:typescript@7.0.2"` in the
  `args`. Without it, `tsc` does not start if your Node comes from `mise`.
- **The first Python edit says `not checked` if `python3` is a shim of `mise`.** A shim needs 1.2 seconds, and
  basedpyright asks it some times: 7 seconds, and the limit is 5. The next edits are fast. To repair that, put your
  Python, for example `"python@3.12"`, before `"pipx:basedpyright@1.40.2"` in the `args`: 0.5 seconds.
- After 3 failed starts in a row, the port says `not checked (off)` until the worker starts again.
- At the end of a worker, Roam kills basedpyright before it can remove its temporary folder. 1 empty `pyright-*` folder
  then stays in the temporary folder of the machine, for each Python root.

Do this on each machine where the agent works:

1. Install `mise`. It must be in the `PATH` of an SSH command: `ssh <machine> mise --version`.
2. Install `uv` or `pipx`. basedpyright needs one of them.
3. Run this command (328 MB, and Node 24 if `mise` does not have it):

```sh
mise install node@24 npm:typescript@7.0.2 pipx:basedpyright@1.40.2 aqua:astral-sh/ruff@0.17.7
```

`mise` then warns that the tools are "not activated". That is correct: the port starts them by name.
Without step 3, the first edits say `not checked` during the download.

## `web-fetch`

- The request leaves from the machine of the session. Thus it can read `localhost` and the private network there, as
  `bash` can.
- Only `http` and `https`, and only text: HTML without its tags, or a text file as it is. No image and no PDF.
- At most 50 KB of text, from the first 10 MB. If the text is cut, 1 line of the result tells it.
- The limit is 30 seconds. The agent can ask for 120.
- A page that a script draws in the browser has little text.

## Your pi packages and MCP servers

6 steps, the least risk first. Each one works alone. Do them on the machine where the sessions work. Before steps 1 to
6: `mkdir -p ~/.agents/skills ~/.config/pi`. You can do a step again: it keeps what is there already. A wrong link or an
empty file also stays: delete it first.

**1. Skills:** humanizer, diagram-design and ponytail. A new session has them. This writes 3 links in
`~/.agents/skills`. If `~/.agents` is a link into your dotfiles, they show up in its `git status`.

```sh
add_skill() { ls -d ~/.pi/agent/git/github.com/"$1" > /dev/null && ln -sT ~/.pi/agent/git/github.com/"$1" ~/.agents/skills/"$2"; }
add_skill blader/humanizer/skills/humanizer humanizer
add_skill cathrynlavery/diagram-design/skills/diagram-design diagram-design
add_skill DietrichGebert/ponytail/skills ponytail
```

**2. caveman and ponytail in each prompt.** The file has the text of both packages, level `full`, without updates. It
is active for each agent and each member. This writes `~/.config/pi/AGENTS.md`. If you have one there, it stays: add the
text by hand.

```sh
cp -n "<path>"/roam/ext/agents/AGENTS.md ~/.config/pi/
```

**3. The 6 servers without a key:** notion, cc, linear, tinyfish-docs, yahoo and dolly. This takes only the servers
without `env` and `headers`, and writes `~/.config/pi/mcp.json`. A server that asks for it needs **Sign in**, in the
settings of a session.

```sh
(umask 077; set -C; S=$(jq '.mcpServers |= with_entries(select(.value | has("env") or has("headers") | not))' ~/.pi/agent/mcp.json) && printf '%s\n' "$S" > ~/.config/pi/mcp.json)
```

**4. exa and tinyfish:** add each one in Roam's settings with its address only, then **Sign in**. Roam keeps the key; no
agent sees it. Your tinyfish entry in pi also has the header `X-TinyFish-Access-Mode`. That is a mode, not a key. Roam
refuses `headers`, so tinyfish works without it here.

**In steps 5 and 6, the agent can read the key. Thus each member who can write to it can get the key.** Do them only where
you are the only one who writes, with a key that can do as little as possible.

**5. wanderlog, alpaca, slack and excalidraw:** put the value in the environment of the Roam server, not in the file. The
name must be the same on both sides. Then start the server again from that environment. Each MCP program and `bash` of
that machine can also read the value.

```json
"slack": { "command": "...", "args": ["..."], "env": { "SLACK_TOKEN": "${SLACK_TOKEN}" } }
```

**6. clockify-mcp, connector and atas:** Roam refuses `headers`, so a small program adds them. It needs `make install` in
`roam/`. Make 1 empty file for each server, which only you can read:

```sh
(umask 077; set -C; : > ~/.config/pi/clockify.json)
```

Write in it the final address (the bridge follows no redirect) and the real value (not `${NAME}`):

```json
{ "url": "https://...", "headers": { "x-api-key": "..." } }
```

Then add this to `~/.config/pi/mcp.json`, with full paths:

```json
"clockify-mcp": { "command": "node", "args": ["<path>/roam/ext/bridge/bridge.mjs", "/home/<you>/.config/pi/clockify.json"] }
```

The bridge stops if the file does not have mode 0600. It writes no address and no key itself. But the server's own answers
go on as they are: a server that repeats the key in an answer shows it.

## Turn a port off

Delete its line in `worker.ts`, then run `pi-roam apply`. To turn all ports off, run `pi-roam plugin off roamtui.ext`.

After a change of `acm.json`, `skill-filter.json` or a file in `omp-lib` or `skill-filter-lib`, run `pi-roam restart`.
These files are not in the plugin, so `apply` does not see the change.

## Install and remove

Do this on the machine of the Roam server, when no run is active. Roam starts the open sessions again.

```sh
pi-roam plugin install <path>/roam/ext
pi-roam plugin remove <path>/roam/ext
```

**Keep the whole repository.** Roam makes a link to this folder, and the ports read files in `pi/.pi/agent`. Do not
install from a git worktree that you will remove. Without the repository, the ports go away at the next `apply`, and
Roam does not tell it: the plugin is not in `pi-roam plugin list`. Your sessions work, and the ports come back with the
folder.

**After a removal,** old sessions work. Their old calls keep the field `i`, and old results of `todo`, `skill_search`
and `acm_recall` stay. A slide stays too, but its pins do not show. The model gets the results in its context whole again.
