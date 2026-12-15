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
- New process (`pi`, `pi -p`, also with `--session-id`): pi builds the system
  prompt with the filtered list. No patch is added. This is where the saving
  comes from (Anthropic payloads checked, fresh and 2-turn sessions).
- Live `/reload` in a running session: pi keeps the old system prompt (all
  skills) and appends one system message with the changed `skills` and
  `hidden_skills` sections. That session gets bigger by the new list (about
  10.9k chars for 19 skills), one time. Start a new session to save tokens.
  Seen in the session JSONL on 2026-12-15, not in a payload dump.
