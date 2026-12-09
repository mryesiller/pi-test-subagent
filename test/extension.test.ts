import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import extension from "../src/extension/index.ts";
import type { ResolvedConfig } from "../src/types.ts";

function config(root: string): ResolvedConfig {
  return {
    projectRoot: root,
    framework: "node:test",
    sourceRoots: ["."],
    naming: { pattern: "{dir}/{name}.test.{ext}" },
    allowedWriteGlobs: ["**/*.test.mjs", "**/*.test.ts", "**/*.test.js"],
    extraDenyGlobs: [],
    requireTestLikeName: true,
    allowOverwrite: false,
    retryBudget: 2,
    settleNudges: 2,
    expectations: {},
    testTimeoutMs: 20_000,
    thinking: "off",
    requireEdits: true,
    appendSystem: "",
    skillDirs: [],
    promptDirs: [],
    layers: ["test"],
  };
}

test("extension blocks source writes, records them, and refuses to settle", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-ext-"));
  fs.writeFileSync(path.join(root, "add.mjs"), "export function add(a, b) { return a + b }\n");
  const file = path.join(root, "resolved.json");
  fs.writeFileSync(file, JSON.stringify(config(root)));
  const reportFile = path.join(root, "report.json");
  process.env.PI_TEST_SUBAGENT_CONFIG = file;
  process.env.PI_TEST_SUBAGENT_REPORT = reportFile;
  const tools = new Map<string, { execute: (...args: any[]) => Promise<any> }>();
  const handlers = new Map<string, (...args: any[]) => any>();
  const pi = {
    registerTool(tool: { name: string; execute: (...args: any[]) => Promise<any> }) {
      tools.set(tool.name, tool);
    },
    on(event: string, handler: (...args: any[]) => any) {
      handlers.set(event, handler);
    },
  };
  extension(pi as any);
  const ctx = { cwd: root, hasUI: false, ui: { notify() {}, setStatus() {} } };
  const blocked = await handlers.get("tool_call")?.({ toolName: "write", input: { path: "add.mjs", content: "nope" } }, ctx);
  assert.equal(blocked.block, true);
  assert.match(blocked.reason, /BLOCKED/);
  const shell = await handlers.get("tool_call")?.({ toolName: "bash", input: { command: "node --check add.mjs" } }, ctx);
  assert.equal(shell.block, true);

  const testPath = path.join(root, "add.test.mjs");
  const allowed = await handlers.get("tool_call")?.({ toolName: "write", input: { path: "add.test.mjs", content: "x" } }, ctx);
  assert.equal(allowed, undefined);
  fs.writeFileSync(
    testPath,
    `import test from "node:test";\nimport assert from "node:assert/strict";\nimport { add } from "./add.mjs";\ntest("adds", () => { assert.equal(add(2, 3), 5); });\n`,
  );
  await handlers.get("tool_result")?.({ toolName: "write", isError: false, input: { path: "add.test.mjs" } }, ctx);
  const early = await handlers.get("agent_before_settle")?.({ outcome: "completed", continue: false }, ctx);
  assert.equal(early.continue, true);

  const run = await tools.get("run_tests")?.execute("1", { file: "add.test.mjs" }, undefined, undefined, ctx);
  assert.match(run.content[0].text, /RESULT: PASS/);
  const done = await handlers.get("agent_before_settle")?.({ outcome: "completed", continue: false }, ctx);
  assert.equal(done, undefined);
  await handlers.get("agent_settled")?.();
  const report = JSON.parse(fs.readFileSync(reportFile, "utf8"));
  assert.equal(report.ok, true);
  assert.equal(report.violationsBlocked.length, 2);
  assert.equal(report.files[0].result, "pass");
});
