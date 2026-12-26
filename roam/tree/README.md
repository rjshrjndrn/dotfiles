# Session tree

A plugin for Pi Roam. With it, the terminal (`../tui`) can move a session to an earlier entry (`/tree`) and copy a
session into a new one (`/fork`, `/clone`). After a move, it can add a summary of the branch that you left.

- A move goes to a branch: a conversation with the old entries up to that place. If none ends there, the move makes one.
- All clients of the session follow the move, also the web page.
- You need the right to configure the session (editor or more).
- A move is refused in a run, with a message in the queue, or while a subagent works.

## The summary of the branch that you leave

After a select in `/tree`, the terminal asks pi's question: no summary, a summary, or one with your own prompt. Roam makes
the call with the model and the key of the branch that you go to.

- **You can write and send during the call.** But if you send, the summary does not come. A run on the branch, a newer
  move, an error, and 120 s without an answer do the same. A notice tells why. After a stop of the session on Roam, it
  only tells that Roam has no result.
- **After a lost connection,** a question without an answer comes again. It does not come if another client moved the
  session, if the server has no plugin now, or if Roam does not know the question: a notice tells it. Roam forgets it 5
  minutes after the last client left, or at a restart. Then go back to that branch in `/tree`, and select again.
- **Your own prompt** is in the next text box until a summary comes. Esc in the box deletes it.
- **Esc** cancels the call, if no run is active. At the last moment, Esc can be too late, and the summary comes.
- **A long branch:** only its newest part goes to the model, as much as the model can take.
- **No size limit:** a very long summary goes to the model as it is, as in pi.
- **Cost:** the footer counts a summary that comes. A call without a summary can also cost, but only Roam counts it.
- **The web page** shows the summary as a message from "Someone", with all the text that the model gets.
- **If you close the terminal during the call,** no notice comes. The summary can still come.
- **An older version of this plugin** has no summary: `/tree` works, without the question.

## The copy of a session

- **It reads** what the model gets of the session: messages, tool results and images. After a compaction, that is the
  summary and the messages after it. Other branches are not in the copy.
- **The output of `!!command` is in the copy too,** and each reader of the copy can see it. The model does not get it.
- **It makes** 1 session beside the old one and writes the copy in it. The old session does not change.
- **Rights:** Roam checks yours. You must read the old session and be editor of the place that has it. The copy of a
  private session is private, also when `/fork` is at the first prompt and has nothing to copy. All people who can see
  the place can read the copy of another session.
- **After an error or a lost connection,** look in the list of sessions: an empty session or a full copy can be there.

## Install and remove

Do this on the machine of the Roam server, when no run is active. Roam starts the open sessions again.

```sh
pi-roam plugin install <path>/roam/tree
pi-roam plugin remove <path>/roam/tree
```

**Keep the folder.** Roam makes a link to it, not a copy. Do not install from a git worktree that you will remove.
Without the folder, the next start of the server is without the plugin.

## Your branches and copies

- **Nothing deletes a branch or a copy.** Not a move, and not a removal of the plugin. A copy is a normal session.
- **The web page shows the active branch.** Its search also finds text of the other branches. A click opens such a branch
  at the side with the name "Subagent".
- **Before a removal,** go to the branch that you want. The session stays on it.
- **A draft on the web page** belongs to its branch. It hides at a move and comes back when you move back.
