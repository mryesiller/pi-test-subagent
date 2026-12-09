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
