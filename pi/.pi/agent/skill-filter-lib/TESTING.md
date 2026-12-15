# skill-filter: testing

General method: `~/.pi/agent/TESTING.md`.

## Rules under test

- List a skill only when its file is inside cwd (raw or real path), or its
  name is in `alwaysLoad`. Hide all other skills.
- Hidden skills keep `/skill:name`. The model finds them with the
  `skill_search` tool (BM25 over name and description).
- A missing config is valid. A broken config throws, so pi exits 1 at start.
  On `/reload`, pi shows "Extension issues" and runs without the filter.

## Unit tests

```bash
cd ~/.pi/agent
node acm-lib/node_modules/vitest/vitest.mjs run __tests__/skill-filter
```

## Live test

```bash
~/.pi/agent/skill-filter-lib/tests/live.sh
```

It uses a temp project with one project skill and temp configs. It never
reads the real `~/.pi/agent/skill-filter.json`. It loads only this extension
(`--no-extensions -e`) with `anthropic/claude-haiku-4-5`. It needs
`--approve`, because pi loads project skills only in a trusted project.

| Check | What it proves |
|---|---|
| a | Only the project skill and `alwaysLoad` names are listed. The pointer names `skill_search`. The tool is registered |
| b | `get_commands` (RPC) still lists `skill:<hidden>` |
| c | `skill_search "swing breakout"` ranks `valen-swing` first |
| d | Size of the system prompt with and without the extension |
| e | A broken config makes pi exit 1 and names the file and the key |

## Routing A/B

```bash
RUNS=3 ~/.pi/agent/skill-filter-lib/tests/routing-ab.sh
```

A = the old `rg` pointer (git ref `e36b42d`, temp worktree). B = `skill_search`.
Both arms hide all skills. The prompts do not tell the model to look for a
skill. Pass = the model reads the right `SKILL.md`.

Env flags:

- `SKILL_FILTER_CONFIG=<file>`: use another config file.
- `SKILL_FILTER_DEBUG=<dir>`: write each provider payload to `<dir>`.

## Results (2026-12-15, pi 1.10.0, Haiku 4.5)

- Unit: 48 tests pass. Live: a, b, c, e pass.
- d, in `~/llm-wiki`: the system prompt goes from 33,741 to 17,241 chars. The
  `skill_search` schema adds 605 chars. Net saving: about 4.0k tokens per
  request.
- Routing A/B, 3 runs each:

| Arm | Clear ("Valen Chua swing breakout setups") | Vague ("ingest this video: <url>") |
|---|---|---|
| A, `rg` pointer | 0/3 | 0/3 |
| B, `skill_search` | 3/3 | 3/3 |

  Arm A had the pointer in its prompt (payload checked). The model ignored it
  and used `ls` or `yt-dlp`. The older 3/3 result for the pointer came from a
  prompt that told the model to find a skill first.
- Limits: one model, 3 runs per cell, and a temp cwd with only `CLAUDE.md`.
- New process: pi builds the system prompt with the filtered list, so the
  saving applies. Live `/reload`: pi keeps the old system prompt and appends
  a patch one time, so that session gets bigger. Start a new session.
