---
name: failing-test-triage
description: Decide whether a failing test is a test mistake or a source bug. Use whenever run_tests shows a failure.
---
# Failing test triage

Read the failure, then the source lines it concerns.

A. SUITE ERROR or "is not a function" -> fix the import. Check find_testable.
B. Timeout -> an unresolved promise or a real timer. Remove the time dependence.
C. Assertion mismatch -> recompute the answer WITHOUT using the received value.
   - Your expectation was wrong -> fix the expectation.
   - Your expectation matches the spec and the code disagrees -> skip the test and add `BUG?: expected X, got Y`.
   - Unsure -> skip with BUG? and write "unsure".
D. Flaky -> remove time or randomness.

Never copy the received value into the expectation, delete the test, or loosen it to toBeDefined. Never edit source. Then run_tests again.
