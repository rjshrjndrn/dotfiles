# Decisions

Each row says what we chose, why, and what you can change. "You" means you decided it. "Council" means that Fable, the
project manager, decided it for you.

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

## Lost connection

| # | Decision | Why | Who |
|---|---|---|---|
| 8 | The terminal attaches again from zero, in the same process. | Old state across a gap is the risk. | Council |
| 9 | It never sends an unconfirmed message again. The text goes to the editor, and the first Enter only warns. | A message must not run two times without your choice. | Council |
| 10 | No copy of unsent messages on disk. | The terminal cannot know when it may delete the copy. | Council |

## Cut

| # | Cut | Why | Who |
|---|---|---|---|
| 11 | Labels in `/tree` | Roam has none. None of your 24 stored sessions uses one. | Council |
| 12 | Saved terminal settings | The terminal never writes to your pi folder. | Council |
| 13 | Ctrl+P model cycle | `/model` does the same. | Council |
| 14 | `!command`, image paste, `/import`, `/export`, `/share`, `/login` | Each needs new work for Roam. The web page has a login. | Council |

## Trial

| # | Decision | Why | Who |
|---|---|---|---|
| 15 | Your trial server is in `~/roam-trial`, port 45857. No agent uses it. | Its data stays in one folder. | You |
| 16 | The work goes on before your trial result. | You asked us not to wait. A trial result can change work that is already built. | You |
