# TLA gate

A plugin for Pi Roam: the `tla-gate` extension of pi for the agents of a session. A repo names its guards in
`.pi/tla-gate.json`. An agent can edit guarded code only after the TLA+ spec of that guard passes the model checker.

- `edit` and `write` of guarded code are blocked until `tlc_check` passes. A change of the spec ends the pass.
- 1 message cannot change the spec and the code of a guard. Also, while an agent changes the spec, no other agent of
  the session can change the code, and the reverse. The blocked agent sends its edit again.
- Each fault blocks: a broken config, no spec, no library, no checker, a folder on another machine.
- A stop of the worker (Roam does it after some idle minutes) ends each pass. Run `tlc_check` again.
- An agent cannot edit `.pi/tla-gate.json`. After your change, `pi-roam restart` makes it active.

The gate is for an agent that cooperates. It is not a security boundary.

## Install and remove

Do this on the machine of the Roam server, when no run is active. The first command gets the model checker.

```sh
npm ci --prefix <path>/pi/.pi/agent/tla-gate-lib
pi-roam plugin install <path>/roam/tla-gate
pi-roam plugin remove <path>/roam/tla-gate
```

**Keep this repo.** Roam makes a link to the folder, and the gate uses `pi/.pi/agent/tla-gate-lib` of the same repo. Do
not install from a git worktree that you will remove.

## What the gate does not see

- the shell, and the tools of other plugins
- a plugin that changes the arguments of a call after the gate (Roam runs the plugins by name)
- a person: an upload on the web page, a terminal pane, a move of the session to another folder during an edit
- another session, a pi or an editor on the same folder

`model/RoamGate.tla` has the rules, and `make model` checks them.
