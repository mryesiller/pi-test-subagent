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
    runTimeoutMs: 60_000,
    idleTimeoutMs: 0,
    maxStepsWithoutRun: 6,
    cleanupUnverified: "mark",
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
  assert.equal(report.files[0].action, "created");
});

test("further green run_tests calls say done and the second one stops the agent", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-ext-"));
  fs.writeFileSync(path.join(root, "add.mjs"), "export function add(a, b) { return a + b }\n");
  const file = path.join(root, "resolved.json");
  fs.writeFileSync(file, JSON.stringify(config(root)));
  const reportFile = path.join(root, "report.json");
  process.env.PI_TEST_SUBAGENT_CONFIG = file;
  process.env.PI_TEST_SUBAGENT_REPORT = reportFile;
  const tools = new Map<string, { execute: (...args: any[]) => Promise<any> }>();
  const handlers = new Map<string, (...args: any[]) => any>();
  extension({
    registerTool(tool: { name: string; execute: (...args: any[]) => Promise<any> }) {
      tools.set(tool.name, tool);
    },
    on(event: string, handler: (...args: any[]) => any) {
      handlers.set(event, handler);
    },
  } as any);
  let aborted = 0;
  const ctx = { cwd: root, hasUI: false, ui: { notify() {}, setStatus() {} }, abort() { aborted += 1; } };
  fs.writeFileSync(
    path.join(root, "add.test.mjs"),
    `import test from "node:test";\nimport assert from "node:assert/strict";\nimport { add } from "./add.mjs";\ntest("adds", () => { assert.equal(add(2, 3), 5); });\n`,
  );
  await handlers.get("tool_call")?.({ toolName: "write", input: { path: "add.test.mjs", content: "x" } }, ctx);
  await handlers.get("tool_result")?.({ toolName: "write", isError: false, input: { path: "add.test.mjs" }, content: [] }, ctx);
  const first = await tools.get("run_tests")?.execute("1", { file: "add.test.mjs" }, undefined, undefined, ctx);
  assert.match(first.content[0].text, /RESULT: PASS/);
  const second = await tools.get("run_tests")?.execute("2", { file: "add.test.mjs" }, undefined, undefined, ctx);
  assert.match(second.content[0].text, /RESULT: DONE/);
  assert.equal(aborted, 0);
  const third = await tools.get("run_tests")?.execute("3", { file: "add.test.mjs" }, undefined, undefined, ctx);
  assert.match(third.content[0].text, /Stop calling tools/);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(aborted, 1);
  const settled = await handlers.get("agent_before_settle")?.({ outcome: "completed", continue: false }, ctx);
  assert.equal(settled, undefined);
  await handlers.get("agent_settled")?.();
  const report = JSON.parse(fs.readFileSync(reportFile, "utf8"));
  assert.equal(report.finished, "done");
  assert.equal(report.ok, true);
  assert.equal(report.reliability.testRuns, 1);
  assert.equal(report.reliability.failedAttempts, 0);
  assert.equal(report.runBudget.maxCallsOnFile, 1);
  assert.equal(report.runBudget.retriesAfterFirst, 0);
});

test("a later edit keeps a new file marked created, and an existing file is edited", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-ext-"));
  const file = path.join(root, "resolved.json");
  fs.writeFileSync(file, JSON.stringify(config(root)));
  const reportFile = path.join(root, "report.json");
  process.env.PI_TEST_SUBAGENT_CONFIG = file;
  process.env.PI_TEST_SUBAGENT_REPORT = reportFile;
  const handlers = new Map<string, (...args: any[]) => any>();
  extension({
    registerTool() {},
    on(event: string, handler: (...args: any[]) => any) {
      handlers.set(event, handler);
    },
  } as any);
  const ctx = { cwd: root, hasUI: false, ui: { notify() {}, setStatus() {} } };
  const call = handlers.get("tool_call")!;
  const result = handlers.get("tool_result")!;
  await call({ toolName: "write", input: { path: "new.test.mjs", content: "x" } }, ctx);
  await result({ toolName: "write", isError: false, input: { path: "new.test.mjs" }, content: [] }, ctx);
  await call({ toolName: "edit", input: { path: "new.test.mjs" } }, ctx);
  await result({ toolName: "edit", isError: false, input: { path: "new.test.mjs" }, content: [] }, ctx);
  fs.writeFileSync(path.join(root, "old.test.mjs"), "test('a', () => {});\n");
  await call({ toolName: "edit", input: { path: "old.test.mjs" } }, ctx);
  await result({ toolName: "edit", isError: false, input: { path: "old.test.mjs" }, content: [] }, ctx);
  await handlers.get("agent_settled")?.();
  const report = JSON.parse(fs.readFileSync(reportFile, "utf8"));
  const byPath = new Map(report.files.map((row: { path: string; action: string }) => [row.path, row.action]));
  assert.equal(byPath.get("new.test.mjs"), "created");
  assert.equal(byPath.get("old.test.mjs"), "edited");
});

test("exploration is blocked until run_tests after the first write", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-ext-"));
  const file = path.join(root, "resolved.json");
  fs.writeFileSync(file, JSON.stringify({ ...config(root), maxStepsWithoutRun: 1 }));
  process.env.PI_TEST_SUBAGENT_CONFIG = file;
  const handlers = new Map<string, (...args: any[]) => any>();
  extension({
    registerTool() {},
    on(event: string, handler: (...args: any[]) => any) {
      handlers.set(event, handler);
    },
  } as any);
  const ctx = { cwd: root, hasUI: false, ui: { notify() {}, setStatus() {} } };
  const call = handlers.get("tool_call")!;
  const result = handlers.get("tool_result")!;
  fs.writeFileSync(path.join(root, "src.ts"), "export const n = 1;\n");
  assert.equal(await call({ toolName: "read", input: { path: "src.ts" } }, ctx), undefined);
  await call({ toolName: "write", input: { path: "src.test.mjs", content: "x" } }, ctx);
  await result({ toolName: "write", isError: false, input: { path: "src.test.mjs" }, content: [] }, ctx);
  assert.equal(await call({ toolName: "read", input: { path: "src.ts" } }, ctx), undefined);
  const blocked = await call({ toolName: "read", input: { path: "src.ts" } }, ctx);
  assert.equal(blocked.block, true);
  assert.match(blocked.reason, /run_tests/);
  await result({ toolName: "run_tests", isError: false, input: { file: "src.test.mjs" }, content: [] }, ctx);
  assert.equal(await call({ toolName: "edit", input: { path: "src.test.mjs" } }, ctx), undefined);
});

test("session-created test file can be overwritten with write; pre-existing test file cannot", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-ext-"));
  const file = path.join(root, "resolved.json");
  fs.writeFileSync(file, JSON.stringify(config(root)));
  process.env.PI_TEST_SUBAGENT_CONFIG = file;
  const handlers = new Map<string, (...args: any[]) => any>();
  extension({
    registerTool() {},
    on(event: string, handler: (...args: any[]) => any) {
      handlers.set(event, handler);
    },
  } as any);
  const ctx = { cwd: root, hasUI: false, ui: { notify() {}, setStatus() {} } };
  const call = handlers.get("tool_call")!;
  const result = handlers.get("tool_result")!;

  // Created in this session: overwrite with write is allowed.
  assert.equal(await call({ toolName: "write", input: { path: "fresh.test.mjs", content: "v1" } }, ctx), undefined);
  fs.writeFileSync(path.join(root, "fresh.test.mjs"), "v1");
  await result({ toolName: "write", isError: false, input: { path: "fresh.test.mjs" }, content: [] }, ctx);
  assert.equal(await call({ toolName: "write", input: { path: "fresh.test.mjs", content: "v2" } }, ctx), undefined);

  // Pre-existing on disk before session touched it: overwrite with write is blocked.
  fs.writeFileSync(path.join(root, "existing.test.mjs"), "old");
  const blocked = await call({ toolName: "write", input: { path: "existing.test.mjs", content: "new" } }, ctx);
  assert.equal(blocked.block, true);
  assert.match(blocked.reason, /already exists/);
});

test("reading own test file and failed edits do not hit maxStepsWithoutRun deadlock", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-ext-"));
  const file = path.join(root, "resolved.json");
  fs.writeFileSync(file, JSON.stringify({ ...config(root), maxStepsWithoutRun: 1 }));
  process.env.PI_TEST_SUBAGENT_CONFIG = file;
  const handlers = new Map<string, (...args: any[]) => any>();
  extension({
    registerTool() {},
    on(event: string, handler: (...args: any[]) => any) {
      handlers.set(event, handler);
    },
  } as any);
  const ctx = { cwd: root, hasUI: false, ui: { notify() {}, setStatus() {} } };
  const call = handlers.get("tool_call")!;
  const result = handlers.get("tool_result")!;

  fs.writeFileSync(path.join(root, "src.ts"), "export const n = 1;\n");
  fs.writeFileSync(path.join(root, "src.test.mjs"), "test('a', () => {});\n");
  await call({ toolName: "write", input: { path: "src.test.mjs", content: "x" } }, ctx);
  await result({ toolName: "write", isError: false, input: { path: "src.test.mjs" }, content: [] }, ctx);

  // Failed edit increments then decrements stepsSinceRun, so it does not consume budget.
  assert.equal(await call({ toolName: "edit", input: { path: "src.test.mjs" } }, ctx), undefined);
  await result({ toolName: "edit", isError: true, input: { path: "src.test.mjs" }, content: [] }, ctx);

  // Reading own test file is always exempt, even repeatedly.
  assert.equal(await call({ toolName: "read", input: { path: "src.test.mjs" } }, ctx), undefined);
  assert.equal(await call({ toolName: "read", input: { path: "src.test.mjs" } }, ctx), undefined);

  // Source file read uses the 1 remaining slot, then the second source read is blocked.
  assert.equal(await call({ toolName: "read", input: { path: "src.ts" } }, ctx), undefined);
  const blocked = await call({ toolName: "read", input: { path: "src.ts" } }, ctx);
  assert.equal(blocked.block, true);
  assert.match(blocked.reason, /run_tests/);
});
