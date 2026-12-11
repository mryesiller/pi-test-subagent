# Changelog

## Unreleased

- Fix `edit`/`read`/`write` deadlock in the extension: session-created test files can be rewritten with `write` when `edit` fails to match (pre-existing test files remain edit-only), `read` on the agent's own test file is exempt from `maxStepsWithoutRun`, and failed `edit`/`write` calls no longer consume `stepsSinceRun`.
- Add blocking `"probe"` lint check for `expect.soft(...)` and `// probe` assertions.
- Tune `examples/devtools-local-model` profile for 2-bit local models (`maxTests: 18`, `retryBudget: 5`, `testTimeoutMs: 30000`, two-step workflow).

- `retryBudget` is the cap on full `run_tests` calls per file, including the first. The next call is refused and is not counted, so the report cannot show more calls than the cap. The report field is `runBudget` (`callsPerFile`, `maxCallsOnFile`, `retriesAfterFirst`). `reliability.testRuns` is the sum of full calls. `reliability.failedAttempts` is how many of those calls failed. The old `retries` object is gone.
- `expectations.met` is false when no test file was created or edited, and when a file has fewer executed tests than `minTests`.
- A wall-clock or idle timeout still writes `finished: "timeout"` and exits `3`. The child process group is signaled, then killed. Other failed runs exit `1`. Config errors stay `2`.
- After every edited file is already green, another `run_tests` returns `RESULT: DONE` and does not run the suite. The second such call stops the agent with `finished: "done"`.
- The default instructions tell the model to assert every enum value, lookup-table key, switch arm, and named variant.
