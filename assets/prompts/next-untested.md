---
description: Pick an untested source file and write its tests
argument-hint: "[name-prefix]"
---
1. find_testable untested=true prefix="${1:-}" limit=10.
2. Take the first candidate.
3. Read it fully, write tests next to it, run_tests until RESULT: PASS.
4. Reply with the short summary.
