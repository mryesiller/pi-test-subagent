---
name: test-runner
description: How to run tests in this session. Use when a test file will not load or you need to know which command is allowed.
---
# Running tests

- Only `run_tests` with a test-file path. It runs the project's framework (vitest, jest, node:test, or pytest) on that one file.
- RESULT: PASS is required before you finish. RESULT: FAIL lists failures and line numbers. WARNING lines are rule violations in the test file (`.only`, snapshots, tautologies, missing expects). A file with those warnings is not PASS.
- Do not run the whole suite. Do not use a shell. Do not use `node --check` as a substitute for tests.
- If the runner is missing, stop and say so. Do not install packages.
