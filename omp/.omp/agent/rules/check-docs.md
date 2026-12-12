---
description: Check library, tool and API behavior in current documentation before you plan or implement. Do not use model memory as the source.
alwaysApply: true
---
# Check current documentation

Your training data is old. Before you plan or implement a change, check each assumption about a library, framework, SDK, CLI tool, API, or cloud service in current documentation.

## Procedure

1. Use Context7 first. It gives library, framework and SDK documentation and code examples.
   - Step 1: run `mcp__cc_resolve_library_id` to get the library ID. Use the official name, for example "Next.js", not "nextjs".
   - Step 2: run `mcp__cc_query_docs` with that library ID.
   - Make a maximum of 3 Context7 calls for each question.
2. If Context7 does not give the answer, use `web_search`.
   - Describe the ideal page. Do not write only keywords.
   - If the results are noisy, add a date limit or a `site:` limit.
   - Use `web_search` also to find best practices and real examples.
3. Prefer primary sources: official documentation, release notes, and the source code of the project.
4. Put more than one URL in one `read` call when you can.

## Rules

- Do the check before the implementation, not after.
- Give a link to the source for each fact that you got from the check.
- If you did not check a claim, mark it `[INFERENCE]`. Do not state it as a fact.
