import assert from "node:assert/strict";
import test from "node:test";
import { buildReport, formatReport } from "../src/report.ts";
import { newTracker, recordEdit, recordRun, settleDecision } from "../src/settle.ts";

const opts = { maxNudges: 3, retryBudget: 4, requireEdits: true };

test("settle allows a run with no edits when edits are not required", () => {
  assert.equal(settleDecision(newTracker(), { ...opts, requireEdits: false }).action, "allow");
});

test("settle nudges until tests are run green, then allows", () => {
  const tracker = newTracker();
  recordEdit(tracker, "lib/a.test.ts");
  assert.equal(settleDecision(tracker, opts).action, "nudge");
  recordRun(tracker, "lib/a.test.ts", true, 0, 5);
  assert.equal(settleDecision(tracker, opts).action, "allow");
});

test("settle asks again when a file is edited after a green run", () => {
  const tracker = newTracker();
  recordEdit(tracker, "lib/a.test.ts");
  recordRun(tracker, "lib/a.test.ts", true, 0, 3);
  recordEdit(tracker, "lib/a.test.ts");
  assert.equal(settleDecision(tracker, opts).action, "nudge");
  recordRun(tracker, "lib/a.test.ts", false, 2, 3);
  assert.equal(settleDecision(tracker, opts).action, "nudge");
});

test("settle stops after the nudge cap", () => {
  const tracker = newTracker();
  recordEdit(tracker, "lib/a.test.ts");
  for (let i = 0; i < opts.maxNudges; i++) assert.equal(settleDecision(tracker, opts).action, "nudge");
  assert.equal(settleDecision(tracker, opts).action, "warn");
});

test("settle gives up on a file that exhausted the retry budget", () => {
  const tracker = newTracker();
  recordEdit(tracker, "lib/a.test.ts");
  for (let i = 0; i < 4; i++) recordRun(tracker, "lib/a.test.ts", false, 1, 2);
  assert.equal(settleDecision(tracker, opts).action, "warn");
});

test("settle names only the unverified file", () => {
  const tracker = newTracker();
  recordEdit(tracker, "a.test.ts");
  recordEdit(tracker, "b.test.ts");
  recordRun(tracker, "a.test.ts", true, 0, 2);
  const decision = settleDecision(tracker, opts);
  assert.equal(decision.action, "nudge");
  assert.match(decision.action === "nudge" ? decision.message : "", /b\.test\.ts/);
  assert.doesNotMatch(decision.action === "nudge" ? decision.message : "", /a\.test\.ts:/);
});

test("report is ok only when every edited file passed", () => {
  const tracker = newTracker();
  recordEdit(tracker, "src/a.test.ts");
  recordRun(tracker, "src/a.test.ts", true, 0, 4);
  const actions = new Map([["src/a.test.ts", "created" as const]]);
  const details = new Map([["src/a.test.ts", { warnings: [], passedCount: 4, skipped: 1 }]]);
  const report = buildReport({
    framework: "vitest",
    tracker,
    actions,
    details,
    violations: [{ tool: "write", path: "src/a.ts", reason: "BLOCKED" }],
    skippedTargets: [],
    retryBudget: 4,
    expectations: { minTests: 4 },
    requireEdits: true,
  });
  assert.equal(report.ok, true);
  assert.equal(report.finished, "clean");
  assert.equal(report.files[0]?.passed, 4);
  assert.equal(report.violationsBlocked.length, 1);
  assert.match(formatReport(report), /OK/);
  assert.match(formatReport(report), /rule violations blocked: 1/);
});

test("settle refuses a green file that exceeds maxTests", () => {
  const tracker = newTracker();
  recordEdit(tracker, "lib/a.test.ts");
  recordRun(tracker, "lib/a.test.ts", true, 0, 31);
  const decision = settleDecision(tracker, { ...opts, maxTests: 25 });
  assert.equal(decision.action, "nudge");
  assert.match(decision.action === "nudge" ? decision.message : "", /at most 25/);
});

test("maxTests fails the verdict and a truncated run explains why nothing was written", () => {
  const over = newTracker();
  recordEdit(over, "lib/csv-to-sql-v2.test.ts");
  recordRun(over, "lib/csv-to-sql-v2.test.ts", true, 0, 31);
  const tooMany = buildReport({
    framework: "vitest",
    tracker: over,
    actions: new Map([["lib/csv-to-sql-v2.test.ts", "created"]]),
    details: new Map([["lib/csv-to-sql-v2.test.ts", { warnings: [], passedCount: 31, skipped: 0 }]]),
    violations: [],
    skippedTargets: [],
    retryBudget: 4,
    expectations: { minTests: 8, maxTests: 25 },
    requireEdits: true,
  });
  assert.equal(tooMany.ok, false);
  assert.equal(tooMany.expectations.met, false);
  assert.match(tooMany.expectations.notes.join("\n"), /31 tests > maxTests 25/);

  const none = buildReport({
    framework: "vitest",
    tracker: newTracker(),
    actions: new Map(),
    details: new Map(),
    violations: [],
    skippedTargets: [],
    retryBudget: 4,
    expectations: {},
    requireEdits: true,
    diagnostics: { attempts: 1, startedAt: Date.now(), stopReason: "length", notes: [] },
  });
  assert.equal(none.finished, "no_edits");
  assert.equal(none.ok, false);
  assert.match(none.diagnostics.notes.join("\n"), /output token limit/);
  assert.equal(none.reliability.attempts, 1);
  assert.equal(none.reliability.stopReason, "length");
  assert.match(formatReport(none), /stop length/);
});

test("report records budget exhaustion and missed expectations", () => {
  const tracker = newTracker();
  recordEdit(tracker, "src/a.test.ts");
  recordRun(tracker, "src/a.test.ts", false, 2, 1);
  const report = buildReport({
    framework: "jest",
    tracker,
    actions: new Map([["src/a.test.ts", "edited"]]),
    details: new Map([["src/a.test.ts", { warnings: [], passedCount: 0, skipped: 0 }]]),
    violations: [],
    skippedTargets: [{ target: "missing", reason: "no source file matched" }],
    retryBudget: 1,
    expectations: { minTests: 3 },
    requireEdits: true,
  });
  assert.equal(report.ok, false);
  assert.equal(report.finished, "budget_exhausted");
  assert.equal(report.expectations.met, false);
  assert.equal(report.skippedTargets[0]?.target, "missing");
});
