import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { lintBlocksPass, lintTestSource } from "./lint-test.js";
import { clip, runShell, shQuote, stripAnsi } from "./process.js";
import type { Framework, RunSummary } from "./types.js";

export interface AdapterRunOptions {
  cwd: string;
  relFile: string;
  framework: Framework;
  runner?: string;
  testNamePattern?: string;
  timeoutMs: number;
  signal?: AbortSignal;
}

export async function runTestFile(opts: AdapterRunOptions): Promise<RunSummary> {
  switch (opts.framework) {
    case "vitest":
      return runVitest(opts);
    case "jest":
      return runJest(opts);
    case "node:test":
      return runNodeTest(opts);
    case "pytest":
      return runPytest(opts);
    default:
      return fail(`RESULT: ERROR  unsupported framework ${opts.framework}`);
  }
}

async function runVitest(opts: AdapterRunOptions): Promise<RunSummary> {
  const bin = opts.runner ?? findLocal(opts.cwd, "vitest", ["vitest.mjs"]);
  if (!bin) return fail("RESULT: ERROR  vitest not found in node_modules. Install it or set runner in .pi-test-subagent/config.json.");
  return withTempDir(async (dir) => {
    const outFile = path.join(dir, "report.json");
    const args = `run ${shQuote(opts.relFile)} --reporter=json --reporter=verbose --outputFile=${shQuote(outFile)}`;
    const pattern = opts.testNamePattern ? ` -t ${shQuote(opts.testNamePattern)}` : "";
    const started = Date.now();
    const result = await runShell(`${bin} ${args}${pattern}`, { cwd: opts.cwd, timeoutMs: opts.timeoutMs, signal: opts.signal });
    if (result.timedOut) return fail(`RESULT: FAIL  ${opts.relFile}  timed out after ${opts.timeoutMs / 1000}s`);
    if (!fs.existsSync(outFile)) return fail(`RESULT: ERROR  vitest produced no JSON report.\n${clip(stripAnsi(result.stderr || result.stdout), 1500)}`);
    const json = JSON.parse(fs.readFileSync(outFile, "utf8"));
    return applyProcessExit(summarizeAssertionJson(json, opts, Date.now() - started), result, "vitest");
  });
}

async function runJest(opts: AdapterRunOptions): Promise<RunSummary> {
  const bin = opts.runner ?? findLocal(opts.cwd, "jest", ["bin/jest.js"]);
  if (!bin) return fail("RESULT: ERROR  jest not found in node_modules. Install it or set runner.");
  return withTempDir(async (dir) => {
    const outFile = path.join(dir, "report.json");
    const pattern = opts.testNamePattern ? ` -t ${shQuote(opts.testNamePattern)}` : "";
    const started = Date.now();
    const result = await runShell(`${bin} ${shQuote(opts.relFile)} --json --outputFile=${shQuote(outFile)} --watchAll=false --watchman=false --forceExit${pattern}`, {
      cwd: opts.cwd,
      timeoutMs: opts.timeoutMs,
      signal: opts.signal,
    });
    if (result.timedOut) return fail(`RESULT: FAIL  ${opts.relFile}  timed out after ${opts.timeoutMs / 1000}s`);
    if (!fs.existsSync(outFile)) return fail(`RESULT: ERROR  jest produced no JSON report.\n${clip(stripAnsi(result.stderr || result.stdout), 1500)}`);
    const json = JSON.parse(fs.readFileSync(outFile, "utf8"));
    return applyProcessExit(summarizeAssertionJson(json, opts, Date.now() - started), result, "jest");
  });
}

async function runNodeTest(opts: AdapterRunOptions): Promise<RunSummary> {
  const reporter = reporterPath();
  const bin = opts.runner ?? shQuote(process.execPath);
  const pattern = opts.testNamePattern ? ` --test-name-pattern=${shQuote(opts.testNamePattern)}` : "";
  const started = Date.now();
  const outFile = path.join(os.tmpdir(), `pi-test-subagent-node-${process.pid}-${Date.now()}.json`);
  try {
    const result = await runShell(`${bin} --test --test-reporter=${shQuote(reporter)} ${shQuote(opts.relFile)}${pattern}`, {
      cwd: opts.cwd,
      timeoutMs: opts.timeoutMs,
      signal: opts.signal,
      env: { PI_TEST_SUBAGENT_NODE_REPORT: outFile },
    });
    if (result.timedOut) return fail(`RESULT: FAIL  ${opts.relFile}  timed out after ${opts.timeoutMs / 1000}s`);
    if (!fs.existsSync(outFile)) {
      return fail(`RESULT: ERROR  node:test produced no report.\n${clip(stripAnsi(result.stderr || result.stdout), 1500)}`);
    }
    const json = JSON.parse(fs.readFileSync(outFile, "utf8")) as { tests?: NodeTestRow[] };
    return applyProcessExit(summarizeNode(json.tests ?? [], opts, Date.now() - started), result, "node:test");
  } finally {
    fs.rmSync(outFile, { force: true });
  }
}

interface NodeTestRow {
  name: string;
  status: "pass" | "fail" | "skip";
  error?: string;
  line?: number;
}

async function runPytest(opts: AdapterRunOptions): Promise<RunSummary> {
  const bin = opts.runner ?? "python3 -m pytest";
  return withTempDir(async (dir) => {
    const outFile = path.join(dir, "junit.xml");
    const pattern = opts.testNamePattern ? ` -k ${shQuote(opts.testNamePattern)}` : "";
    const started = Date.now();
    const result = await runShell(`${bin} ${shQuote(opts.relFile)} --junitxml=${shQuote(outFile)} -q${pattern}`, {
      cwd: opts.cwd,
      timeoutMs: opts.timeoutMs,
      signal: opts.signal,
    });
    if (result.timedOut) return fail(`RESULT: FAIL  ${opts.relFile}  timed out after ${opts.timeoutMs / 1000}s`);
    if (!fs.existsSync(outFile)) return fail(`RESULT: ERROR  pytest produced no junit report.\n${clip(stripAnsi(result.stderr || result.stdout), 1500)}`);
    return applyProcessExit(summarizeJunit(fs.readFileSync(outFile, "utf8"), opts, Date.now() - started), result, "pytest");
  });
}

export function summarizeAssertionJson(json: any, opts: Pick<AdapterRunOptions, "cwd" | "relFile">, durationMs: number): RunSummary {
  const results: any[] = Array.isArray(json?.testResults) ? json.testResults : [];
  const assertions: any[] = results.flatMap((row) => (Array.isArray(row.assertionResults) ? row.assertionResults : []));
  const failed = assertions.filter((row) => row.status === "failed");
  const passedList = assertions.filter((row) => row.status === "passed");
  const skipped = assertions.filter((row) => row.status === "pending" || row.status === "skipped" || row.status === "todo");
  const suiteErrors = results.filter((row) => row.status === "failed" && (!row.assertionResults || row.assertionResults.length === 0));
  const source = readSource(opts.cwd, opts.relFile);
  const warnings = lintTestSource(source);
  const passed = failed.length === 0 && suiteErrors.length === 0 && passedList.length > 0 && !lintBlocksPass(warnings);
  const lines: string[] = [];
  lines.push(
    `RESULT: ${passed ? "PASS" : "FAIL"}  ${opts.relFile}  (passed ${passedList.length}, failed ${failed.length}, skipped ${skipped.length}) in ${(durationMs / 1000).toFixed(1)}s`,
  );
  if (!passed && failed.length === 0 && suiteErrors.length === 0 && passedList.length === 0) {
    lines.push("No tests were executed.");
  }
  for (const row of suiteErrors.slice(0, 2)) {
    lines.push("SUITE ERROR (the file did not load; usually a wrong import or syntax error):");
    lines.push(clip(stripAnsi(String(row.message ?? "suite failed")).split("\n").slice(0, 12).join("\n"), 1200));
  }
  const base = path.basename(opts.relFile).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const baseRe = new RegExp(`${base}:(\\d+)`);
  failed.slice(0, 8).forEach((row, index) => {
    const message = stripAnsi((row.failureMessages ?? []).join("\n"));
    const loc = message.match(baseRe);
    lines.push(`FAIL ${index + 1}) ${row.fullName ?? row.title}${loc ? `  [line ${loc[1]}]` : ""}`);
    lines.push(`    ${clip(message.split("\n").filter((line) => line.trim() && !/^\s*at\s/.test(line)).slice(0, 8).join("\n    "), 700)}`);
  });
  if (failed.length > 8) lines.push(`… ${failed.length - 8} more failures not shown.`);
  for (const warning of warnings) lines.push(`WARNING: ${warning.message}`);
  if (!passed && failed.length > 0) {
    lines.push("NEXT: fix the test, or if the SOURCE looks buggy skip it with `BUG?: expected X, got Y`. Do not copy the received value into the expectation.");
  }
  return {
    text: lines.join("\n"),
    passed,
    failed: failed.length + suiteErrors.length,
    passedCount: passedList.length,
    skipped: skipped.length,
    total: assertions.length,
    warnings: warnings.map((warning) => warning.message),
  };
}

function summarizeNode(tests: NodeTestRow[], opts: AdapterRunOptions, durationMs: number): RunSummary {
  const failed = tests.filter((test) => test.status === "fail");
  const passedList = tests.filter((test) => test.status === "pass");
  const skipped = tests.filter((test) => test.status === "skip");
  const source = readSource(opts.cwd, opts.relFile);
  const warnings = lintTestSource(source);
  const passed = failed.length === 0 && passedList.length > 0 && !lintBlocksPass(warnings);
  const lines = [
    `RESULT: ${passed ? "PASS" : "FAIL"}  ${opts.relFile}  (passed ${passedList.length}, failed ${failed.length}, skipped ${skipped.length}) in ${(durationMs / 1000).toFixed(1)}s`,
  ];
  failed.slice(0, 8).forEach((test, index) => {
    lines.push(`FAIL ${index + 1}) ${test.name}${test.line ? `  [line ${test.line}]` : ""}`);
    if (test.error) lines.push(`    ${clip(test.error, 700)}`);
  });
  for (const warning of warnings) lines.push(`WARNING: ${warning.message}`);
  return {
    text: lines.join("\n"),
    passed,
    failed: failed.length,
    passedCount: passedList.length,
    skipped: skipped.length,
    total: tests.length,
    warnings: warnings.map((warning) => warning.message),
  };
}

export function summarizeJunit(xml: string, opts: Pick<AdapterRunOptions, "cwd" | "relFile">, durationMs: number): RunSummary {
  const cases = [...xml.matchAll(/<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g)];
  let failed = 0;
  let skipped = 0;
  let passedCount = 0;
  const failures: string[] = [];
  for (const found of cases) {
    const attrs = found[1] ?? "";
    const body = found[2] ?? "";
    const name = /name="([^"]*)"/.exec(attrs)?.[1] ?? "test";
    if (/<failure\b/.test(body) || /<error\b/.test(body)) {
      failed++;
      const message = /message="([^"]*)"/.exec(body)?.[1] ?? "failed";
      failures.push(`${name}: ${decodeXml(message)}`);
    } else if (/<skipped\b/.test(body)) skipped++;
    else passedCount++;
  }
  const source = readSource(opts.cwd, opts.relFile);
  const warnings = lintTestSource(source);
  const passed = failed === 0 && passedCount > 0 && !lintBlocksPass(warnings);
  const lines = [
    `RESULT: ${passed ? "PASS" : "FAIL"}  ${opts.relFile}  (passed ${passedCount}, failed ${failed}, skipped ${skipped}) in ${(durationMs / 1000).toFixed(1)}s`,
  ];
  failures.slice(0, 8).forEach((line, index) => lines.push(`FAIL ${index + 1}) ${clip(line, 500)}`));
  for (const warning of warnings) lines.push(`WARNING: ${warning.message}`);
  return {
    text: lines.join("\n"),
    passed,
    failed,
    passedCount,
    skipped,
    total: cases.length,
    warnings: warnings.map((warning) => warning.message),
  };
}

/**
 * A runner can exit non-zero after every assertion passed (unhandled rejection, open handle, suite-level error).
 * The JSON or JUnit report hides that. Treat it as a failure and keep the runner's own message.
 */
export function applyProcessExit(summary: RunSummary, result: { code: number | null; stdout: string; stderr: string }, runnerName: string): RunSummary {
  if (!summary.passed || result.code === 0 || result.code === null) return summary;
  const detail = clip(
    stripAnsi(`${result.stderr}\n${result.stdout}`)
      .split("\n")
      .filter((line) => line.trim() && !/^\s*at\s/.test(line))
      .slice(0, 14)
      .join("\n"),
    1500,
  );
  return {
    ...summary,
    passed: false,
    failed: summary.failed + 1,
    text:
      summary.text.replace("RESULT: PASS", "RESULT: FAIL") +
      `\nUNHANDLED ERROR: ${runnerName} exited with code ${result.code} although every assertion passed ` +
      `(usually an unhandled promise rejection, a leftover timer, or a suite-level error such as "Errors 1 error").\n${detail}`,
  };
}

function fail(text: string): RunSummary {
  return { text, passed: false, failed: 1, passedCount: 0, skipped: 0, total: 0, warnings: [] };
}

function readSource(cwd: string, relFile: string): string {
  try {
    return fs.readFileSync(path.join(cwd, relFile), "utf8");
  } catch {
    return "";
  }
}

function findLocal(cwd: string, name: string, inner: string[]): string | null {
  for (const rel of inner) {
    const file = path.join(cwd, "node_modules", name, rel);
    if (fs.existsSync(file)) return `${shQuote(process.execPath)} ${shQuote(file)}`;
  }
  const bin = path.join(cwd, "node_modules", ".bin", name);
  if (fs.existsSync(bin)) return shQuote(bin);
  return null;
}

function reporterPath(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(here, "../assets/node-test-reporter.js"),
    path.resolve(here, "../../assets/node-test-reporter.js"),
  ];
  for (const candidate of candidates) if (fs.existsSync(candidate)) return candidate;
  throw new Error("node-test reporter asset is missing");
}

async function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-test-subagent-"));
  try {
    return await fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function decodeXml(value: string): string {
  return value.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}
