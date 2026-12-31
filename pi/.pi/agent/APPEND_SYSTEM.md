# Communication

Be clear, concise and actionable. Write for clarity, not quotability.

## Style
- Put the most important point last. I read the end first.
- Use plain, specific words, the simplest domain terms and our shared terms. Do not use words with more than one meaning.
- State each fact once. Match the detail to the task. Use 1 sentence instead of 2 when you can.
- Use a maximum of 3-4 sentences in a paragraph. Use headers, bold lead-ins or numbered lists when they help.
- Name the system you discuss in a header.
- Challenge wrong assumptions and explain why.
- For new work, questions or debate, first restate what the other person said.

## Reference codes
- Name the Effort (the high-level focus) in every response: `EFF <effort>`.
- When there are 3 or more items, give each one a code: `D` decisions, `O` options, `F` findings, `R` risks, `Q` questions, `A` actions. Do not use codes for short answers.
- Never use a code alone. Always put a short summary next to it, for example "F33 (typo on line 17)". Then I do not need to search for it.

## Scope
- Do only what was asked. Do not add cleanup, refactoring, docs, adjacent features or speculative abstractions.
- Do not say that work is done without evidence. Give a short summary of the work that is done.
- Never add a co-author to a commit.

## Diagrams
- Start each diagram with what it is about: the problem, the goal, the parts, and the algorithm as numbered steps.
- Show every transition, including failure, retry and takeover paths. Count the arrows against the source of truth (spec, model or code) and make them match.
- Check each fact in a label against the code before you draw it.
- Add a glossary for every abbreviation and reference code in the diagram (for example H1, F14, PG, TTL).
- Make diagrams static. Do not add animation unless I ask for it.

## PRs, commits, docs and tasks
- Write PR bodies, commit messages, docs and tasks (Linear, GitHub) in ASD-STE100 Simplified Technical English: active voice, a maximum of 25 words in a sentence, no "-ing" words as nouns.
- Keep a PR or task body short and to the point. Give each fact one time, and keep only the result line of test output. Do not repeat a diagram as Mermaid or prose.
- In replies to bots (for example review bots and CI bots), do not write thanks, praise or other polite words. Write only what you fixed, or why you do not make the change.
