# TLA gate

A plugin for Pi Roam: the `tla-gate` extension of pi for the agents of a session. A repo names its guards in
`.pi/tla-gate.json`. An agent can edit guarded code only after the TLA+ spec of that guard passes the model checker.

- `edit` and `write` of guarded code are blocked until `tlc_check` passes. A change of the spec ends the pass.
- 1 message cannot change the spec and the code of a guard. Also, while an agent changes the spec, no other agent of
  the session can change the code, and the reverse. The blocked agent sends its edit again.
- A broken config, no spec, no library and no checker also block.
- A session with its folder on another machine has no `edit` and no `write`, also without a guard: the gate cannot read
  that folder.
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

**This link has a risk.** If the plugin cannot load (you moved the folder, or its code has a fault), Roam starts the
next worker without it, and guarded code is free. Do these 2 things:

1. Add this line to the `AGENTS.md` of each guarded repo. Roam sends it to the agent also when the gate is absent:

```
This repo has a TLA gate. Without the tool `tlc_check`, change no code: tell the person that the gate is absent.
```

2. After each move or change of this repo, run `pi-roam apply`, then `pi-roam plugin list`. The line `roamtui.tla-gate`
   must end with the version. No line, or a word after the version ("failed", "needs install"), means no gate.

### Second way: Roam does not work without the gate

With the device policy, a worker without the gate does not start. Roam accepts only a folder of root there, so this is a
copy. **Do all steps again after each change of the plugin:** an old copy is an old gate. The policy is for each Pi Roam
of this machine.

```sh
pi-roam plugin remove <path>/roam/tla-gate   # with the link too, Roam does not start
sudo rm -rf /opt/pi-roam-gate
sudo mkdir -p /etc/pi /opt/pi-roam-gate/roam /opt/pi-roam-gate/pi/.pi/agent
sudo cp -r --no-preserve=ownership <path>/roam/tla-gate /opt/pi-roam-gate/roam/
sudo cp -r --no-preserve=ownership <path>/pi/.pi/agent/tla-gate-lib /opt/pi-roam-gate/pi/.pi/agent/
sudo chmod -R go-w,a+rX /opt/pi-roam-gate
echo '{"plugins":{"sources":["/opt/pi-roam-gate/roam/tla-gate"]}}' | sudo tee /etc/pi/pi.json
pi-roam restart
pi-roam plugin list | grep tla-gate          # must say "required"
```

If this gate breaks, each session says `worker exited`. To work without it: `sudo rm /etc/pi/pi.json`, then
`pi-roam restart`.

## Names that start with a dot

A glob skips them: `src/**` does not guard `src/.b.ts` or `src/.x/a.ts`. Write the dot: `src/.x/**`, `pi/.pi/**`.

## What the gate does not see

- the shell, and the tools of other plugins
- a plugin that changes the arguments of a call after the gate (Roam runs the plugins by name)
- a person: an upload on the web page, a terminal pane, a move of the session to another folder during an edit
- another session, a pi or an editor on the same folder
- a spec file that is a link, a hard link to guarded code, and a folder link to outside of the repo
- a new git repo, or a valid `.git` file, in a guarded folder: the search for the config stops there, so the code below it
  is free. An agent can write such a file

After a `kill -9` of a worker, its model check can stay. `pkill everystate` ends all checks of the machine.

`model/RoamGate.tla` has the rules, and `make model` checks them.
