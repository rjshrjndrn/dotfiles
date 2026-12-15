# skill-filter: testing

General method: `~/.pi/agent/TESTING.md`.

## Unit tests

```bash
cd ~/.pi/agent
node acm-lib/node_modules/vitest/vitest.mjs run __tests__/skill-filter.test.ts
```

## Live test

```bash
~/.pi/agent/skill-filter-lib/tests/live.sh            # checks a, b, d
ROUTING=1 ~/.pi/agent/skill-filter-lib/tests/live.sh  # adds check c
```

The script uses a temp project and a temp config. It never reads the real
`~/.pi/agent/skill-filter.json`. It loads only this extension
(`--no-extensions -e`), with `anthropic/claude-haiku-4-5`.

| Check | What it proves |
|---|---|
| a | Hidden skills leave `<available_skills>`, other skills stay, `<hidden_skills>` is added |
| b | `get_commands` (RPC) still lists `skill:<hidden>` |
| c | The model finds a hidden skill through the pointer (opt-in, model-dependent) |
| d | Size of the system prompt with and without the filter |

Env flags:

- `SKILL_FILTER_CONFIG=<file>`: use another config file.
- `SKILL_FILTER_DEBUG=<dir>`: write each provider payload to `<dir>`.

## Results (2026-12-15, pi 1.10.0)

- a, b: pass.
- c: 3 of 3 runs pass. Each run did `rg` over the pointer folders, then read
  `valen-swing/SKILL.md`. The prompt named the topic clearly. A vague prompt is
  a weaker case and is not tested.
- d: 3 hidden skills save 1,272 chars (about 318 tokens).
- Turn 1 uses the filtered list directly. Pi rebuilds the full system prompt;
  it does not append a patch (Anthropic payloads checked, fresh and 2-turn
  sessions). A session that turns the filter on mid-way gets one rebuilt
  prompt, so one cache miss.
