---
description: Write unit tests for one source file
argument-hint: "<path>"
---
Write unit tests for "$1".
1. find_testable target="$1".
2. Read the file completely.
3. Test exported behavior. Cover a normal case, an empty or boundary case, and an invalid or error case.
4. Create the test file next to the source using the naming rule in your instructions, or edit the existing test file.
5. run_tests until RESULT: PASS. Source looks buggy -> skip that case with `BUG?: expected X, got Y`.
6. Reply with the short summary.
