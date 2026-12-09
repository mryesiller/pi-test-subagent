---
description: Re-run a failing test file and fix the tests
argument-hint: "<path/to/test-file>"
---
The test file "$1" is failing or unverified.
1. run_tests file="$1".
2. For each failure, read the source and follow failing-test-triage. Fix the test, or skip a source bug with `BUG?: expected X, got Y`.
3. Re-run until RESULT: PASS.
4. Reply with the short summary.
