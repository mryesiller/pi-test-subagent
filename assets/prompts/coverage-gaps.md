---
description: Add tests for exports that no test mentions yet
argument-hint: "<path-or-module>"
---
Fill test gaps for "$1".
1. find_testable target="$1". Exports marked ✗ are not mentioned; · means no test file.
2. Read those exports and the existing test file.
3. Add tests only for the missing behavior. Use edit when a test file exists.
4. run_tests until RESULT: PASS. Source bugs -> skip with `BUG?`.
5. Reply with the short summary, including what you left uncovered.
