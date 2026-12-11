---
description: Use strict TDD for every code change. Write a failing test before the implementation.
alwaysApply: true
---
# Strict TDD

This rule replaces the default test policy. Use strict TDD for every change to the behavior of code. There are no exceptions and no shortcuts.

Code is not proven until data proves it. A test that you ran is the data.

## Procedure

1. Define the behavior. Write in plain words what must occur, before you change code.
2. Write the test cases first. The tests are the specification.
3. Run the tests. Make sure that they fail (red). Make sure that they fail for the expected reason.
4. Write the minimum code that makes the tests pass. Do not write more.
5. Run the tests again. Make sure that they pass (green).
6. Refactor if necessary. Run the tests again after the refactor.

## Rules

- If you write implementation before a test, stop. Delete the implementation. Write the test first.
- If the user tells you to skip the tests ("just do it", "skip tests"), push back. Code without tests is not proven.
- A bug fix starts with a test that shows the bug. The test must fail before the fix and pass after the fix.
- A change that keeps behavior (rename, move, typing) needs no new test. The existing tests must stay green.
