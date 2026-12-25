# Decisions

Each row says what we chose, why, and what you can change. "You" means you decided it. "Council" means that Fable, the
project manager, decided it for you. To change a council decision, name its number.

## Base

| # | Decision | Why | Who |
|---|---|---|---|
| 1 | Roam is the core and stays unmodified. Each UI attaches to it. | You want layers that you can add and remove. | You |
| 2 | The terminal is pi's own screen, not a copy of it. | You want its history, double Esc and `/tree`. | You |
| 3 | The terminal calls no model and loads no user extension. | An extension sent session text to a second provider in a test. | Council |
| 4 | An action without a rule for Roam is refused with a message. | Without it, an action can seem to work but change nothing on Roam. | Council |

## Branch moves

| # | Decision | Why | Who |
|---|---|---|---|
| 5 | A small Roam plugin (`tree/`) does the move. | Roam has no public call for it. | Council |
| 6 | A select in a run stops the run first, then moves. | The model shows that a Stop after the move hides withdrawn messages. | Council |
| 7 | When another client moves the session, the terminal ends with a message. | A live redraw costs more than a new start. | Council |
| 31 | `/tree` asks for a summary after the move, not before it. This replaces an earlier cut. | The move and your next message never wait for the model. | Council |
| 31a | No summary if the branch has a new message, a run or a newer move. A notice tells why. | The model must not get it in the middle of its work. | Council |

## Lost connection

| # | Decision | Why | Who |
|---|---|---|---|
| 8 | The terminal attaches again from zero, in the same process. | Old state across a gap is the risk. | Council |
| 9 | It never sends an unconfirmed message again. The text goes to the editor, and the first Enter only warns. | A message must not run two times without your choice. | Council |
| 10 | No copy of unsent messages on disk. | The terminal cannot know when it may delete the copy. | Council |

## Commands

| # | Decision | Why | Who |
|---|---|---|---|
| 15 | `/model` shows a plain list, not pi's selector. | pi's selector contacts the real providers. | Council |
| 16 | The footer shows only what Roam says. It shows a cost only if Roam has one. | A wrong value is worse than none. | Council |
| 17 | `/settings` is refused as a whole. This replaces an earlier plan to allow some rows. | pi's menu shows a success for a refused value. | Council |
| 18 | A compaction shows a notice at its start and end. Esc does not cancel it. | The cancel costs more than its use. | Council |
| 19 | Alt+Up (take back queued messages) is cut. Say "build Alt+Up" to reverse it. | It needs the largest model and gets the lowest use. The web page can do it. | Council |
| 20 | `/resume` and `/new` refuse while a message is unconfirmed. | The message must not go to the wrong session. | Council |
| 21 | `/fork` and `/clone` are built, in the `tree/` plugin. | A test copied a whole conversation, with its tool calls. The earlier plan was to cut them. | Council |
| 35 | `/resume` is a plain list. Delete and rename are not in it. | The delete key of pi's list shows a success, but Roam keeps the session. | Council |
| 36 | `/new` takes the model and folder of the present session. | Roam's defaults can give no model. Then the first message fails. | Council |
| 37 | For a fork, the terminal sends only ids. The server copies the messages. | A terminal that sends messages could write false answers. | Council |
| 38 | A server crash during a fork can leave an empty session. We do not delete it. | Faulty delete code could remove a real session. | Council |

## Your extensions

| # | Decision | Why | Who |
|---|---|---|---|
| 22 | The terminal loads an extension only by `--extension <file>`. We test `footer` and `tmux-attention`. | An extension can send session text to a network. | Council |
| 23 | An extension cannot replace the editor. | Our editor holds the guards against a double send. | Council |
| 24 | `tla-gate` is the only plugin for Roam's agent now. | It is your own rule, and its library works without pi. | Council |
| 25 | Not built now: `acm`, `sec`, `skill-filter`, and `omp`. | Most need a rewrite. Each can get its own round. | Council |
| 26 | Not needed on Roam: `subagent`, `auto-session-name`, `image-resize`, `gateway-hide`, `session-switch`, `adhoc-commands`, `reload-all`. | Roam does this, with some loss. | Council |

## Cut

| # | Cut | Why | Who |
|---|---|---|---|
| 27 | Labels in `/tree` | Roam has none. None of your 24 stored sessions uses one. | Council |
| 28 | Saved terminal settings | The terminal never writes to your pi folder. | Council |
| 29 | Ctrl+P model cycle | `/model` does the same. | Council |
| 30 | `!command`, image paste, `/import`, `/export`, `/share`, `/login` | Each needs new work for Roam. The web page has a login. | Council |

## Trial

| # | Decision | Why | Who |
|---|---|---|---|
| 32 | Your trial server is in `~/roam-trial`, port 45857. The council does not use it. | Its data stays in one folder. | You |
| 33 | The work goes on before your trial result. | You asked us not to wait. A trial result can change work that is already built. | You |
| 34 | An OpenTunnel address with a random name goes to the trial server. Authelia does not protect it, only the Roam sign-in. | You asked for a link. | You |
