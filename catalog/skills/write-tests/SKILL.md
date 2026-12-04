---
name: write-tests
description: Add focused automated tests for a change — cover the behaviour, the edges, and the failure modes, then run them.
---

# Writing tests

Use this skill when adding tests for new code or a bug fix.

## Approach

1. **Find the test runner.** Look at the project's config (package.json,
   pyproject, build file) to learn how tests are written and run here. Match
   the existing framework and conventions; do not introduce a new one.
2. **Test behaviour, not implementation.** Assert on observable outputs and
   effects, so a refactor that preserves behaviour does not break the test.
3. **Cover three kinds of case** for each unit:
   - the normal path with representative input,
   - the edges (empty, zero, maximum, boundary values),
   - the failure modes (invalid input, missing dependency) — assert the error
     is handled, not that it crashes.
4. **For a bug fix, write the failing test first.** Confirm it reproduces the
   bug, then make it pass with the fix. That proves the fix addresses the real
   cause.
5. **Keep tests isolated and deterministic.** No shared mutable state, no
   dependence on wall-clock time, network, or test ordering. Inject or fake
   anything non-deterministic.
6. **Run the tests.** A test you have not executed is not evidence. Run them,
   confirm they pass, and confirm they fail when the code is broken.

## What good looks like

- Each test name states the behaviour it pins.
- A reader can tell from the assertions what the code is supposed to do.
- The suite runs fast and gives the same result every time.
