---
name: pure-function-tests
description: Table-driven unit tests for pure functions with independently derived expected values. Use for parsers, converters, calculators, formatters, and validators.
---
# Pure function tests

1. Read the function and its types. Note defaults, thrown errors, and result shape (`{ ok, error }` vs throw).
2. Build a table of cases with literal expected values.
3. Expected values come from a spec, a comment that shows the arithmetic, or a known vector. Never from running the function.
4. Add one boundary (empty, 0, 1, max), one invalid input, and a round-trip when an inverse exists.
5. Use `toBe` for primitives, `toEqual` for objects, `toBeCloseTo` for floats, and `toThrow` for errors.
6. One behavior per test. Name the test by the behavior.
