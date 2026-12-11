import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { applyProcessExit, runTestFile, summarizeAssertionJson, summarizeJunit } from "../src/adapters.ts";
import { lintBlocksPass, lintTestSource } from "../src/lint-test.ts";
import { testPathFor } from "../src/naming.ts";
import { scanExports } from "../src/discover.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("naming and export scan", () => {
  assert.equal(testPathFor("src/clamp.ts", "{dir}/{name}.test.{ext}"), "src/clamp.test.ts");
  assert.equal(testPathFor("clamp.ts", "{dir}/{name}.test.{ext}"), "clamp.test.ts");
  assert.equal(testPathFor("pkg/mod.py", "{dir}/test_{name}.py"), "pkg/test_mod.py");
  const names = scanExports(
    `export function a(x: number): number {\n return x }\nexport const c = (y: string) => y\nexport class K {}\nexport type T = 1\nexport { e, f as g } from "./x"\nexport default function main() {}\ndef add(x, y):\n    return x\n`,
  ).map((item) => item.name);
  assert.deepEqual(names, ["a", "c", "K", "e", "g", "main", "add"]);
});

test("static lint blocks copied expectations, .only, snapshots, and probe assertions", () => {
  const warnings = lintTestSource(`it.only("a", () => { expect(fn(1)).toBe(fn(1)); expect(x).toMatchSnapshot(); });`);
  assert.ok(warnings.some((warning) => warning.code === "only"));
  assert.ok(warnings.some((warning) => warning.code === "tautology"));
  assert.ok(warnings.some((warning) => warning.code === "snapshot"));

  const softWarnings = lintTestSource(`it("b", () => { expect.soft(1).toBe(-1e9); });`);
  assert.ok(softWarnings.some((warning) => warning.code === "probe"));
  assert.equal(lintBlocksPass(softWarnings), true);

  const commentWarnings = lintTestSource(`it("c", () => { expect(x).toBe(-1e9) // probe: reveals x });`);
  assert.ok(commentWarnings.some((warning) => warning.code === "probe"));
  assert.equal(lintBlocksPass(commentWarnings), true);
});

test("summarize vitest JSON and junit", () => {
  const bad = summarizeAssertionJson(
    { testResults: [{ status: "failed", assertionResults: [{ status: "failed", title: "t", fullName: "d > t", failureMessages: ["expected 3 to be 4\n    at /repo/lib/a.test.ts:12:5"] }] }] },
    { cwd: "/repo", relFile: "lib/a.test.ts" },
    50,
  );
  assert.equal(bad.passed, false);
  assert.match(bad.text, /FAIL 1\) d > t  \[line 12\]/);
  const junit = summarizeJunit(
    `<testsuite><testcase name="adds"></testcase><testcase name="bad"><failure message="expected 1"></failure></testcase></testsuite>`,
    { cwd: "/repo", relFile: "test_add.py" },
    10,
  );
  assert.equal(junit.passedCount, 1);
  assert.equal(junit.failed, 1);
  assert.match(junit.text, /RESULT: FAIL/);
});

test("a non-zero exit with every assertion passing is a failure", () => {
  const summary = applyProcessExit(
    { text: "RESULT: PASS  a.test.ts  (passed 1, failed 0, skipped 0) in 0.1s", passed: true, failed: 0, passedCount: 1, skipped: 0, total: 1, warnings: [] },
    { code: 1, stdout: "Errors  1 error", stderr: "Unhandled Rejection\nError: boom" },
    "vitest",
  );
  assert.equal(summary.passed, false);
  assert.match(summary.text, /RESULT: FAIL/);
  assert.match(summary.text, /UNHANDLED ERROR/);
  assert.match(summary.text, /boom/);
  const clean = applyProcessExit(
    { text: "RESULT: PASS", passed: true, failed: 0, passedCount: 1, skipped: 0, total: 1, warnings: [] },
    { code: 0, stdout: "", stderr: "" },
    "jest",
  );
  assert.equal(clean.passed, true);
});

test("vitest unhandled rejection is not reported as a pass", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-vitest-unhandled-"));
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ type: "module" }));
  fs.writeFileSync(
    path.join(dir, "boom.test.ts"),
    `import { expect, it } from "vitest";\nit("passes", () => { expect(1 + 1).toBe(2); });\nPromise.reject(new Error("boom-unhandled"));\n`,
  );
  const summary = await runTestFile({
    cwd: dir,
    relFile: "boom.test.ts",
    framework: "vitest",
    runner: `${process.execPath} ${path.join(root, "node_modules/vitest/vitest.mjs")}`,
    timeoutMs: 60_000,
  });
  assert.equal(summary.passed, false, summary.text);
  assert.match(summary.text, /UNHANDLED ERROR/);
  assert.match(summary.text, /boom-unhandled/);
});

test("runs a vitest file", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-vitest-"));
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ type: "module" }));
  fs.writeFileSync(path.join(dir, "add.ts"), "export function add(a: number, b: number) { return a + b }\n");
  fs.writeFileSync(
    path.join(dir, "add.test.ts"),
    `import { describe, expect, it } from "vitest";\nimport { add } from "./add.ts";\ndescribe("add", () => { it("adds", () => { expect(add(2, 3)).toBe(5); }); });\n`,
  );
  const summary = await runTestFile({
    cwd: dir,
    relFile: "add.test.ts",
    framework: "vitest",
    runner: `${process.execPath} ${path.join(root, "node_modules/vitest/vitest.mjs")}`,
    timeoutMs: 60_000,
  });
  assert.equal(summary.passed, true, summary.text);
  assert.equal(summary.passedCount, 1);
});

test("runs a jest file", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-jest-"));
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({}));
  fs.writeFileSync(path.join(dir, "sum.js"), "function add(a, b) { return a + b }\nmodule.exports = { add };\n");
  fs.writeFileSync(
    path.join(dir, "sum.test.js"),
    `const { add } = require("./sum");\ntest("adds", () => { expect(add(1, 2)).toBe(3); });\n`,
  );
  const summary = await runTestFile({
    cwd: dir,
    relFile: "sum.test.js",
    framework: "jest",
    runner: `${process.execPath} ${path.join(root, "node_modules/jest/bin/jest.js")}`,
    timeoutMs: 60_000,
  });
  assert.equal(summary.passed, true, summary.text);
});

test("runs a node:test file", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-node-"));
  fs.writeFileSync(
    path.join(dir, "add.test.mjs"),
    `import test from "node:test";\nimport assert from "node:assert/strict";\ntest("adds", () => { assert.equal(2 + 2, 4); });\n`,
  );
  const summary = await runTestFile({ cwd: dir, relFile: "add.test.mjs", framework: "node:test", timeoutMs: 30_000 });
  assert.equal(summary.passed, true, summary.text);
});

test("runs pytest when it is installed", async (t) => {
  const probe = spawnSync("python3", ["-m", "pytest", "--version"], { encoding: "utf8" });
  if (probe.status !== 0) {
    t.skip("pytest is not installed");
    return;
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-py-"));
  fs.writeFileSync(path.join(dir, "add.py"), "def add(a, b):\n    return a + b\n");
  fs.writeFileSync(path.join(dir, "test_add.py"), "from add import add\n\ndef test_add():\n    assert add(2, 3) == 5\n");
  const summary = await runTestFile({ cwd: dir, relFile: "test_add.py", framework: "pytest", timeoutMs: 30_000 });
  assert.equal(summary.passed, true, summary.text);
});
