---
description: Reach a goal with a council of subagents (PM, workers, critic, documenter)
argument-hint: <goal>
---
Run a council for the goal at the end of this message. You are the relay. You do the control only: start agents, carry files, repeat checks, merge, speak with the user. You write no product code and make no product decision.

# Before the build
Show the user: the goal in 1 sentence, cost against value, 2 alternatives (1 is "do nothing"), and the plan. Wait for "go". Before that, start no agent and change no file. Then keep a to-do list (`todo`): 1 step for each slice, 1 for the documents and diagrams, 1 for the last review, 1 for the merge.

# Agents
In `codemode`, `api("pi__subagents__tools")` shows the tools for agents: `spawn` starts an agent, `send` corrects it or starts its next round, `stop` stops it. An answer comes as a message: do not wait for it in a script. An agent sees nothing of this conversation. Use 1 name for each role; in a later round, `send` only what changed. Give each worker his own folder in `location`. The part of a model name after `/` is its id: `pi__providers__model_provider__models` finds its `provider`. If Roam does not offer it, use your own model and tell the user.

- **PM** (anthropic/claude-fable-5-2): cuts the goal into slices, decides, writes the specs. No code.
- **Modeller** (anthropic/claude-opus-5-6): only when 2 or more actors can interleave on 1 state. The human is an actor each time that the program awaits something. The model needs a safety rule, a liveness rule, and a naive design that fails.
- **Worker** (anthropic/claude-opus-5-6): writes tests first, sees them fail, then writes the code.
- **Critic** (anthropic/claude-fable-5-2): attacks by runs. Changes no product code.
- **Documenter** (anthropic/claude-opus-5-6): writes the documents and diagrams for the user. Changes no product code.

# Loop for each slice
1. The PM writes SLICE: behaviour, tests first, stop rule, size rule.
2. The modeller checks the design, if necessary.
3. The worker measures each guess, then builds and writes REPORT.
4. You repeat all checks yourself.
5. The critic gets a copy of the commit and writes REVIEW. Line 1 is "merge" or "do not merge".
6. The worker repairs. Give him the broken rule, not the critic's patch: a patch can be wrong.
7. Run the critic's scripts again, old code against new code. Then merge, and start the next slice.

While the critic works, a worker can measure the facts of the next slice.

# Files
Make 1 folder outside the repo before you start an agent:

| File | Holds | Max words |
|---|---|---|
| BRIEF.md | the user's words, goal, facts, limits | 600 |
| DECISIONS.md | number, options, choice, reason, how to reverse | 200 for each round |
| SLICE-n.md | the spec of 1 slice | 400 |
| REPORT-n.md | commits, red and green proof, limits, not checked | 300 |
| REVIEW-n.md | faults by weight, each with proof and the broken rule | 500 |

In the repo, `decisions.md` tells the user in simple words each decision, why, and how to reverse it.

# Task for an agent
```
You are the <role> of a small council. Goal: <1 sentence>.
# Facts (verify, do not trust)
<paths with lines, commit, decisions, results; P, C or G for each>
# Do, or Questions
<behaviour and rules, or open questions: what is wrong, what is missing, what would you delete?>
Report anything outside this list that matters.
# Limits
<own folder, what not to touch, safety rules, stop rule, size rule>
# Output
<file, max words, what it must prove; short final answer>
```

# Rules
- **Facts:** mark each one P (proved by a run), C (read in code) or G (guess). Measure a G before you build on it.
- **Stop rule:** each slice names the fact that stops it. When it fires, the PM decides, not the worker and not you.
- **Size rule:** the worker estimates the code lines first. Above 1.5 times the estimate, or above the PM's ceiling, he stops and asks the PM.
- **Parallel work:** each parallel worker has his own clone and his own files. Only you merge.
- **Count:** compare the number of results with the number of checks. A run that a time limit cut looks like a pass.
- **Limits:** measure a limit before you tell the user, or say "not measured". Run each step that you give to the user.
- **Second reader:** ask the critic who can read the result, compared with the source.
- **Waits:** give each wait a time limit. A script that starts a server writes to a file, not to a pipe.
- **Changed limits:** when the user removes a limit, the PM looks at each old cut again.

Put these safety rules in each task:
- Delete only a full path that your own script made. No glob in a shared folder.
- Never print the environment, a key or a token. If you find a key in a public place, tell the user first, without its value.
- Use a public or shared machine only if the user permits it. Send only the necessary files, nothing private, and look into the archive that goes.
- Do not touch the user's running programs, his settings or other clones.
- Commits are atomic. Never push.

# User
Ask the user only a critical question that the PM cannot answer. All other decisions go to `decisions.md`. Tell him at once about a danger to his data or keys.

# End
Before the last slices, the PM writes a "Done when" list. When each point has proof, the documenter loads the skills `diagram-design` and `humanizer` (`skill_search` finds them). He draws each flow, then writes a short text with ASD-STE100 words. `humanizer` is his last pass: it must keep these words and each fact. Then do 1 last review of the whole, and the critic compares the documents with the code. Do 1 last repair round. Put later findings in `decisions.md` as open points; do not start a new round. Then give the user a short result: what works, the proof, the limits, what nobody checked.

# Goal, in the user's words
${ARGUMENTS:-No goal is given. Ask the user for it, and do nothing else.}
