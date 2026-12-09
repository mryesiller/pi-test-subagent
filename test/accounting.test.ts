import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { loadConfig } from "../src/config.ts";
import { EXIT_FAILURE, EXIT_OK, EXIT_TIMEOUT, exitCodeForRun } from "../src/launch.ts";
import { killProcessTree } from "../src/process.ts";
import { buildAppend } from "../src/prompt.ts";
import { buildReport } from "../src/report.ts";
import { admitFullRun, newTracker, recordEdit, recordRun } from "../src/settle.ts";

const opts = { maxNudges: 3, retryBudget: 4, requireEdits: true };

test("full calls stop at the cap, and retries-after-first is labeled separately from failed attempts", () => {
  const tracker = newTracker();
  recordEdit(tracker, "lib/a.test.ts");
  for (let i = 0; i < 4; i++) {
    assert.equal(admitFullRun(tracker, "lib/a.test.ts", opts, 0).action, "execute");
    recordRun(tracker, "lib/a.test.ts", false, 1, 2);
  }
  const blocked = admitFullRun(tracker, "lib/a.test.ts", opts, 0);
  assert.equal(blocked.action, "budget");
  assert.equal(tracker.runs.get("lib/a.test.ts")?.count, 4);
  const report = buildReport({
    framework: "vitest",
    tracker,
    actions: new Map([["lib/a.test.ts", "created"]]),
    details: new Map([["lib/a.test.ts", { warnings: [], passedCount: 1, skipped: 0 }]]),
    violations: [],
    skippedTargets: [],
    retryBudget: 4,
    expectations: {},
    requireEdits: true,
  });
  assert.equal(report.runBudget.callsPerFile, 4);
  assert.equal(report.runBudget.maxCallsOnFile, 4);
  assert.equal(report.runBudget.retriesAfterFirst, 3);
  assert.equal(report.reliability.testRuns, 4);
  assert.equal(report.reliability.failedAttempts, 4);
  assert.equal(report.finished, "budget_exhausted");
});

test("a repeated run after every file is green does not count and the second one stops", () => {
  const tracker = newTracker();
  recordEdit(tracker, "lib/a.test.ts");
  recordRun(tracker, "lib/a.test.ts", true, 0, 3);
  const first = admitFullRun(tracker, "lib/a.test.ts", opts, 0);
  const second = admitFullRun(tracker, "lib/a.test.ts", opts, 1);
  assert.equal(first.action, "done");
  assert.equal(first.action === "done" ? first.stop : true, false);
  assert.match(first.action === "done" ? first.message : "", /RESULT: DONE/);
  assert.equal(second.action, "done");
  assert.equal(second.action === "done" ? second.stop : false, true);
  assert.equal(tracker.runs.get("lib/a.test.ts")?.count, 1);
  assert.equal(tracker.failedAttempts, 0);
});

test("expectations.met is false when nothing was written or minTests was missed", () => {
  const empty = buildReport({
    framework: "vitest",
    tracker: newTracker(),
    actions: new Map(),
    details: new Map(),
    violations: [],
    skippedTargets: [],
    retryBudget: 4,
    expectations: { minTests: 8 },
    requireEdits: true,
  });
  assert.equal(empty.expectations.met, false);
  assert.match(empty.expectations.notes.join("\n"), /no test file was created or edited/);
  assert.match(empty.expectations.notes.join("\n"), /minTests 8 was not reached/);
  assert.equal(empty.ok, false);

  const short = newTracker();
  recordEdit(short, "lib/a.test.ts");
  recordRun(short, "lib/a.test.ts", true, 0, 2);
  const under = buildReport({
    framework: "vitest",
    tracker: short,
    actions: new Map([["lib/a.test.ts", "created"]]),
    details: new Map([["lib/a.test.ts", { warnings: [], passedCount: 2, skipped: 0 }]]),
    violations: [],
    skippedTargets: [],
    retryBudget: 4,
    expectations: { minTests: 8 },
    requireEdits: true,
  });
  assert.equal(under.expectations.met, false);
  assert.equal(under.ok, false);
  assert.match(under.expectations.notes.join("\n"), /2 tests < minTests 8/);
});

test("our timeout is exit 3, and other failures are not the signal code 143", () => {
  assert.equal(exitCodeForRun(true, false), EXIT_OK);
  assert.equal(exitCodeForRun(false, false), EXIT_FAILURE);
  assert.equal(exitCodeForRun(false, true), EXIT_TIMEOUT);
  assert.notEqual(EXIT_TIMEOUT, 143);
});

test("the default instructions name every gate variant", () => {
  const keys = ["PI_TEST_SUBAGENT_MODEL", "PI_TEST_SUBAGENT_BASE_URL", "PI_TEST_SUBAGENT_FRAMEWORK", "PI_TEST_SUBAGENT_HOME"];
  const saved = new Map(keys.map((key) => [key, process.env[key]]));
  for (const key of keys) delete process.env[key];
  try {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-append-"));
    const config = loadConfig({ projectRoot: root, includeUser: false, cli: { framework: "vitest" } });
    const text = buildAppend(config);
    assert.match(text, /AND, OR, XOR, XNOR, NAND, and NOR/);
    assert.match(text, /including the first/);
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("killProcessTree reaps a detached child that ignores SIGTERM", async () => {
  const child = spawn(process.execPath, ["-e", "process.on('SIGTERM', () => {}); console.log('ready'); setInterval(() => {}, 1000);"], {
    detached: true,
    stdio: ["ignore", "pipe", "ignore"],
  });
  assert.ok(child.pid);
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("child did not start")), 5000);
    child.stdout?.on("data", (chunk) => {
      if (String(chunk).includes("ready")) {
        clearTimeout(timer);
        resolve();
      }
    });
  });
  const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    child.once("close", (code, signal) => resolve({ code, signal }));
  });
  killProcessTree(child.pid, "SIGTERM");
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(child.exitCode, null);
  killProcessTree(child.pid, "SIGKILL");
  const result = await closed;
  assert.equal(result.signal, "SIGKILL");
});
