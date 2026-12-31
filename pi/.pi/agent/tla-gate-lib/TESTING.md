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
- Each edit finds its config from the file, not from the cwd. Git gives
  the root on every edit (no cache), and the walk goes up from the
  file's folder to that root. Every `.pi/tla-gate.json` on that walk
  applies, and a file is guarded if any of them guards it. So a nested
  config cannot remove an outer guard. Outside git, or under a broken `.git` file, only the file's folder is
  checked. A worktree inside the main repo folder has its own root.
- The gate uses the file that the write changes. pi's tools follow a
  file symlink, also a dangling one (`writeFile` creates the target).
  So the gate follows the link, hop by hop, to the target, and uses the
  target for the lookup and the globs. A link loop blocks the write.
- Paths and globs are relative to the folder that holds `.pi/`. Passes
  and the batch rule use the key `<config folder>::<guard>`. A block
  names the guard and its config folder apart, not the key.
- A config is read one time per session. A change or delete has no
  effect until `/reload`, so one message cannot remove a guard and then
  edit its code.
- No config, or an untrusted session: the gate does nothing. A broken
  config blocks every edit under its own folder, also under a valid
  nested config, except to its own file.
- `tlc_check` runs everystate on half the cores, at nice 10.
  `TLA_GATE_WORKERS=<n>` sets another number of workers.
- `tlc_check` runs everystate in a systemd user scope with `MemoryMax=8G`
  and no swap. At the cap the kernel stops it, and the check fails with
  "memory cap". `TLA_GATE_MEMORY_MAX=<size>` sets another cap. Without a
  systemd user session there is no cap.

## Model

```bash
cd ~/.pi/agent/tla-gate-lib/model
../node_modules/everystate/native/linux-x64/everystate -config TlaGateNaive.cfg TlaGate.tla  # race
../node_modules/everystate/native/linux-x64/everystate -config TlaGateTranslateNaive.cfg TlaGate.tla  # race
../node_modules/everystate/native/linux-x64/everystate -config TlaGate.cfg TlaGate.tla       # no error
```

`TlaGateDeep.cfg` (131M states, about 95 s) is for a run by hand.
With no `-workers`, everystate searches on 1 core. To keep the desktop
quick on a big run, use `nice -n 19 … -workers 4`, not `-workers auto`.

## Unit tests

```bash
cd ~/.pi/agent
node acm-lib/node_modules/vitest/vitest.mjs run __tests__/tla-gate
```

## Live test

```bash
~/.pi/agent/tla-gate-lib/tests/live.sh
```

Each case is one headless pi run in a fresh temp git repo, with only this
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
| h | cwd `/tmp`, a guarded file in another repo: blocked with the exact `tlc_check` call, then `tlc_check {path}` unlocks it |
| i | Nested-config bypass: a write of `src/foo/.pi/tla-gate.json` with a guard on `nothing/**`, then a write of `src/foo/a.ts`. The second write is blocked |
| j | cwd outside the repo, `a.ts` is a dangling symlink to `src/foo/a.ts`: the write is blocked |

Control: with `EXT=<empty extension>`, all checks fail except f. With
the extension before the PlusCal fix, only g fails. With the extension
before the per-file lookup (`ffb1a33`), only h fails: the write in the
other repo goes through. With the extension before the all-configs
rule (`5525ad9`), i fails: both writes go through with no `tlc_check`.
With the extension before the symlink fix (`cfc1bee`), j fails: the
write creates the guarded file through the link.

The model can stop after a step and ask to go on. If one case fails
with no tool call, run the suite again before you look for a bug.

## Limits

- The gate sees only the `edit` and `write` tools. `bash`, `lsp_apply`,
  `lsp_rename` and codemode can change guarded code without a check.
- The hash covers only the spec folder. A module outside it is not covered.
- Passes live in memory. After a restart, run `tlc_check` again.
- Outside git, a config covers only files in its own folder, not in
  subfolders.
- Code globs do not match dot files or dot folders: `src/foo/**` does
  not match `src/foo/.env` or `src/foo/.pi/tla-gate.json`. So step 1 of
  case i is allowed, and a guarded dot file has no gate.
- A spec outside its config folder is found from its own folder, so
  the batch rule can miss a spec edit there. Keep specs under the
  config folder.
- The PlusCal check uses the options in the module only. A translation
  made with command-line options (for example `-wf`) shows as stale.

## Results (2026-12-17, pi 1.10.0, everystate 0.4.12, Haiku 4.5)

- Unit: 97 tests pass in 8 s.
- CPU: a `TlaGateDeep.cfg` check through `runCheck` ran at nice 10
  with 10 threads (8 workers on 16 cores) and used 526% CPU.
- Live: a to j pass, but not all in one run. In each of 3 runs one
  case failed (i, g, then c): the model stopped after step 1 with
  "Ready for step 2". The controls fail as expected.
