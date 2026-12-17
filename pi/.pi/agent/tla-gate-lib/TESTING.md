# tla-gate: testing

General method: `~/.pi/agent/TESTING.md`.

## Rules under test

The rules come from the model `model/TlaGate.tla`.

- Block an `edit` or `write` to guarded code until the spec files pass
  `tlc_check`. A change to any `.tla` or `.cfg` file in the spec folder
  clears the pass (`NoUncheckedCodeWrite`).
- In one message, never allow a spec edit and a code edit of the same
  guard. The naive model finds this race in 17 steps.
- A pass is for the files that the check read. The check runs on a
  snapshot in a temp folder.
- A spec with PlusCal fails when its TLA+ translation is stale or
  missing, with a hint. `tlc_check {translate: true}` writes the new
  translation into the `.tla` file only, then checks it. The gate counts
  this call as a spec edit (`TranslateIsSpec`). As a plain check, the
  naive model finds a race in 17 steps.
- No config, or an untrusted project: the gate does nothing. A broken
  config blocks every edit and write, except to the config file.

## Model

```bash
cd ~/.pi/agent/tla-gate-lib/model
../node_modules/everystate/native/linux-x64/everystate -config TlaGateNaive.cfg TlaGate.tla  # race
../node_modules/everystate/native/linux-x64/everystate -config TlaGateTranslateNaive.cfg TlaGate.tla  # race
../node_modules/everystate/native/linux-x64/everystate -config TlaGate.cfg TlaGate.tla       # no error
```

`TlaGateDeep.cfg` (131M states, about 95 s) is for a run by hand.

## Unit tests

```bash
cd ~/.pi/agent
node acm-lib/node_modules/vitest/vitest.mjs run __tests__/tla-gate
```

## Live test

```bash
~/.pi/agent/tla-gate-lib/tests/live.sh
```

Each case is one headless pi run in a fresh temp repo, with only this
extension (`--no-extensions -e`) and `anthropic/claude-haiku-4-5`.

| Check | What it proves |
|---|---|
| a | A code write is blocked before `tlc_check`. The reason names `tlc_check` |
| b | `tlc_check` returns PASS, then the same write goes through |
| c | A spec change after the pass (by `bash`) blocks code writes again |
| d | A broken invariant: FAIL with a counterexample, and code stays blocked |
| e | A broken config blocks writes and names the config file |
| f | `--no-approve`: the gate is off |
| g | Stale PlusCal: FAIL with the hint, `translate: true` passes, then the write goes through |

Control: with `EXT=<empty extension>`, checks a to e and g fail, and f
passes. With the extension before the PlusCal fix, only g fails: the
first check passes the stale spec.

## Limits

- The gate sees only the `edit` and `write` tools. `bash`, `lsp_apply`,
  `lsp_rename` and codemode can change guarded code without a check.
- The hash covers only the spec folder. A module outside it is not covered.
- Passes live in memory. After a restart, run `tlc_check` again.
- The PlusCal check uses the options in the module only. A translation
  made with command-line options (for example `-wf`) shows as stale.

## Results (2026-12-17, pi 1.10.0, everystate 0.4.12, Haiku 4.5)

- Unit: 55 tests pass in 8 s.
- Live: a to g pass in 51 s. The controls fail as expected.
