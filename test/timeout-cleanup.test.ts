import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { applyUnverifiedCleanup } from "../src/cleanup.ts";
import { loadConfig } from "../src/config.ts";
import { finalizeReport } from "../src/launch.ts";
import type { SessionState } from "../src/session.ts";

function quietEnv(fn: () => void): void {
  const keys = ["PI_TEST_SUBAGENT_MODEL", "PI_TEST_SUBAGENT_BASE_URL", "PI_TEST_SUBAGENT_FRAMEWORK", "PI_TEST_SUBAGENT_HOME"];
  const saved = new Map(keys.map((key) => [key, process.env[key]]));
  for (const key of keys) delete process.env[key];
  try {
    fn();
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test("a killed run still produces a timeout report and marks unverified files", () => {
  quietEnv(() => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-timeout-"));
    fs.writeFileSync(path.join(root, "lib.test.ts"), "// @vitest-environment node\nexport {}\n");
    const config = loadConfig({ projectRoot: root, includeUser: false, cli: { framework: "vitest" } });
    config.requireEdits = true;
    const state: SessionState = {
      version: 1,
      edits: [["lib.test.ts", 1]],
      runs: [],
      actions: [["lib.test.ts", "created"]],
      details: [],
      violations: [],
      skippedTargets: [],
      diagnostics: { attempts: 2, startedAt: Date.now() - 1000, stopReason: "length", notes: [] },
    };
    const report = applyUnverifiedCleanup(
      root,
      finalizeReport(config, null, state, { timedOut: true, idle: false, stderr: "" }, 600_000, 180_000),
      "mark",
    );
    assert.equal(report.finished, "timeout");
    assert.equal(report.ok, false);
    assert.equal(report.files[0]?.result, "not_run");
    assert.equal(report.files[0]?.action, "created");
    assert.deepEqual(report.cleanup?.marked, ["lib.test.ts"]);
    const source = fs.readFileSync(path.join(root, "lib.test.ts"), "utf8");
    assert.match(source, /UNVERIFIED: pi-test-subagent/);
    assert.match(source, /^\/\/ @vitest-environment node\n/);
    assert.match(report.diagnostics.notes.join("\n"), /Wall-clock limit/);
    assert.match(report.diagnostics.notes.join("\n"), /truncated/);
  });
});

test("delete removes created unverified files and a missing report is still JSON", () => {
  quietEnv(() => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-timeout-"));
    fs.writeFileSync(path.join(root, "new.test.ts"), "export {}\n");
    fs.writeFileSync(path.join(root, "old.test.ts"), "export {}\n");
    const config = loadConfig({ projectRoot: root, includeUser: false, cli: { framework: "node:test" } });
    config.requireEdits = true;
    const state: SessionState = {
      version: 1,
      edits: [
        ["new.test.ts", 1],
        ["old.test.ts", 2],
      ],
      runs: [],
      actions: [
        ["new.test.ts", "created"],
        ["old.test.ts", "edited"],
      ],
      details: [],
      violations: [],
      skippedTargets: [],
      diagnostics: { attempts: 1, startedAt: Date.now(), notes: [] },
    };
    const report = applyUnverifiedCleanup(
      root,
      finalizeReport(config, null, state, { timedOut: true, idle: true, stderr: "" }, 600_000, 180_000),
      "delete",
    );
    assert.equal(fs.existsSync(path.join(root, "new.test.ts")), false);
    assert.match(fs.readFileSync(path.join(root, "old.test.ts"), "utf8"), /UNVERIFIED/);
    assert.deepEqual(report.cleanup?.deleted, ["new.test.ts"]);
    assert.deepEqual(report.cleanup?.marked, ["old.test.ts"]);
    assert.match(report.diagnostics.notes.join("\n"), /No progress/);

    const missing = finalizeReport(config, null, null, { timedOut: false, idle: false, stderr: "pi crashed" }, 600_000, 0);
    assert.equal(missing.finished, "timeout");
    assert.equal(missing.ok, false);
    assert.match(missing.diagnostics.notes.join("\n"), /without a report/);
    assert.match(missing.diagnostics.notes.join("\n"), /pi crashed/);
  });
});
