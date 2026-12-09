---
description: Write unit tests for one source file
argument-hint: "<path>"
---
Write unit tests for "$1".
1. find_testable target="$1".
2. Read the file completely.
3. Test exported behavior. Always include an empty or invalid input and a boundary (month 13, 0, min, max). Assert every enum value, lookup key, switch arm, and named variant (every gate AND/OR/XOR/XNOR/NAND/NOR). Derive expected values; do not copy them from the implementation.
4. write a short skeleton, run_tests, then edit to append cases. Do not put the whole file in one response.
5. run_tests until RESULT: PASS. If the source looks buggy, skip that case (`it.skip` / `test.skip`) with `BUG?: expected X, got Y`. Do not encode the bug as the expected value.
6. Reply with the short summary.
