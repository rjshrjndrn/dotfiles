# Session tree

A plugin for Pi Roam. With it, `/tree` in the terminal (`../tui`) can move a session to an earlier entry.

- A move goes to a branch: a conversation with the old entries up to that place. If none ends there, the move makes one.
- All clients of the session follow the move, also the web page.
- You need the right to configure the session (editor or more).
- A move is refused in a run, with a message in the queue, or while a subagent works.

## Install and remove

Do this on the machine of the Roam server, when no run is active. Roam starts the open sessions again.

```sh
pi-roam plugin install <path>/roam/tree
pi-roam plugin remove <path>/roam/tree
```

**Keep the folder.** Roam makes a link to it, not a copy. Do not install from a git worktree that you will remove.
Without the folder, the next start of the server is without the plugin.

## Your branches

- **Nothing deletes a branch.** Not a move, and not a removal of the plugin.
- **The web page shows the active branch.** Its search also finds text of the other branches. A click opens such a branch
  at the side with the name "Subagent".
- **Before a removal,** go to the branch that you want. The session stays on it.
- **A draft on the web page** belongs to its branch. It hides at a move and comes back when you move back.
