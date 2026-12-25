# Session tree

A plugin for Pi Roam. It lets a terminal client (`../tui`) move a session to an earlier entry, as `/tree` of pi does.

- Each move makes a branch: a new conversation of the same session that starts with the old entries. The other branches stay whole.
- The active branch is the main conversation of the session, so the web page follows a move.
- A move is refused when the session has a run, a message in the queue, or a subagent that works.
- A person needs the right to configure the session (editor or more).

Install and remove it on the machine of the Roam server:

```sh
pi-roam plugin install <path>/roam/tree
pi-roam plugin remove <path>/roam/tree
```

After a removal the session stays on its active branch. The web page cannot show the other branches.
