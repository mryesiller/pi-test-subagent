import fs from "node:fs";
import path from "node:path";
import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/** pi's `defineTool` is an identity helper. Kept local so loading this file does not import the package entry. */
function defineTool<T>(tool: T): T {
  return tool;
}

interface ToolCtx {
  cwd: string;
  hasUI: boolean;
  ui: { setStatus(key: string, text: string | undefined): void; notify(message: string, type?: "info" | "warning" | "error"): void };
  signal?: AbortSignal;
  abort?: () => void;
}
import { runTestFile } from "../adapters.js";
import { describeTarget, listUntested } from "../discover.js";
import { checkRead, checkWrite, policyFromConfig, relToCwd, staysInside } from "../guard.js";
import { buildReport } from "../report.js";
import { emptyDiagnostics, writeSession, type FileDetail, type SessionState } from "../session.js";
import { admitFullRun, newTracker, recordEdit, recordRun, resetTracker, settleDecision, type SettleOptions } from "../settle.js";
import type { Diagnostics, ResolvedConfig, SkippedTarget, Violation } from "../types.js";

function loadRuntimeConfig(): ResolvedConfig {
  const file = process.env.PI_TEST_SUBAGENT_CONFIG;
  if (!file || !fs.existsSync(file)) return fallbackConfig();
  return JSON.parse(fs.readFileSync(file, "utf8")) as ResolvedConfig;
}

function fallbackConfig(): ResolvedConfig {
  return {
    projectRoot: process.cwd(),
    framework: "node:test",
    sourceRoots: ["."],
    naming: { pattern: "{dir}/{name}.test.{ext}" },
    allowedWriteGlobs: ["**/*.test.ts", "**/*.test.js", "**/*.spec.ts", "**/*.spec.js", "**/test_*.py", "**/*_test.py"],
    extraDenyGlobs: [],
    requireTestLikeName: true,
    allowOverwrite: false,
    retryBudget: 4,
    settleNudges: 3,
    expectations: {},
    testTimeoutMs: 120_000,
    runTimeoutMs: 600_000,
    idleTimeoutMs: 180_000,
    maxStepsWithoutRun: 6,
    cleanupUnverified: "mark",
    thinking: "off",
    requireEdits: false,
    appendSystem: "",
    skillDirs: [],
    promptDirs: [],
    layers: ["fallback"],
  };
}

function writeReport(config: ResolvedConfig, report: ReturnType<typeof buildReport>): void {
  const file = process.env.PI_TEST_SUBAGENT_REPORT;
  if (!file) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(report, null, 2));
}

export default function piTestSubagent(pi: ExtensionAPI) {
  const config = loadRuntimeConfig();
  const policy = policyFromConfig(config);
  const tracker = newTracker();
  const actions = new Map<string, "created" | "edited">();
  const details = new Map<string, FileDetail>();
  const violations: Violation[] = [];
  const skippedTargets: SkippedTarget[] = [];
  const diagnostics: Diagnostics = emptyDiagnostics();
  const existedBefore = new Map<string, boolean>();
  let stepsSinceRun = 0;
  let wroteTest = false;
  let redundantGreen = 0;
  let stopForDone = false;
  const settleOpts = (): SettleOptions => ({
    maxNudges: config.settleNudges,
    retryBudget: config.retryBudget,
    minTests: config.expectations.minTests,
    maxTests: config.expectations.maxTests,
    requireEdits: config.requireEdits,
  });
  const stateFile = process.env.PI_TEST_SUBAGENT_STATE;

  const persist = () => {
    if (!stateFile) return;
    const state: SessionState = {
      version: 1,
      edits: [...tracker.edits],
      runs: [...tracker.runs],
      actions: [...actions],
      details: [...details],
      violations: [...violations],
      skippedTargets: [...skippedTargets],
      diagnostics,
      failedAttempts: tracker.failedAttempts,
    };
    try {
      writeSession(stateFile, state);
    } catch {
      // A killed process may race the write. The next call retries.
    }
  };

  const runTests = defineTool({
    name: "run_tests",
    label: "Run tests",
    description:
      "Run ONE test file with the project test runner and return RESULT: PASS or RESULT: FAIL, counts, and failures. " +
      "Call this after every write or edit. A name filter does not prove the file is green.",
    promptSnippet: "run_tests: run one test file, returns PASS/FAIL",
    promptGuidelines: ["After writing a test file, call run_tests on it before you finish."],
    parameters: Type.Object({
      file: Type.String({ description: "Test file path relative to the project root" }),
      only: Type.Optional(Type.String({ description: "Optional test-name filter. Does not count as verification." })),
    }),
    async execute(_id: string, params: { file: string; only?: string }, signal: AbortSignal | undefined, _onUpdate: unknown, ctx: ToolCtx) {
      const rel = relToCwd(ctx.cwd, params.file);
      const allowed = rel !== null && checkWrite(ctx.cwd, "edit", rel, false, { ...policy, allowOverwrite: true }).ok;
      if (!rel || !allowed) {
        throw new Error(`run_tests only runs test files inside the project, got: ${params.file}`);
      }
      if (!fs.existsSync(path.join(ctx.cwd, rel))) throw new Error(`Test file does not exist: ${rel}. Create it with write first.`);
      if (!params.only) {
        const admission = admitFullRun(tracker, rel, settleOpts(), redundantGreen);
        if (admission.action === "done") {
          redundantGreen += 1;
          if (admission.stop) {
            stopForDone = true;
            queueMicrotask(() => ctx.abort?.());
          }
          persist();
          return { content: [{ type: "text" as const, text: admission.message }], details: { file: rel, passed: true, failed: 0, total: 0 } };
        }
        if (admission.action === "budget") {
          persist();
          return { content: [{ type: "text" as const, text: admission.message }], details: { file: rel, passed: false, failed: 0, total: 0 } };
        }
      }
      const summary = await runTestFile({
        cwd: ctx.cwd,
        relFile: rel,
        framework: config.framework,
        runner: config.runner,
        testNamePattern: params.only,
        timeoutMs: config.testTimeoutMs,
        signal,
      });
      if (!params.only) {
        recordRun(tracker, rel, summary.passed, summary.failed, summary.total);
        details.set(rel, {
          warnings: summary.warnings,
          passedCount: summary.passedCount,
          skipped: summary.skipped,
          error: summary.text.includes("RESULT: ERROR"),
        });
        stepsSinceRun = 0;
        if (summary.passed && diagnostics.firstGreenAt === undefined) diagnostics.firstGreenAt = Date.now();
        persist();
      }
      if (ctx.hasUI) ctx.ui.setStatus("pi-test-subagent", `${summary.passed ? "pass" : "fail"} ${rel}`);
      return {
        content: [{ type: "text" as const, text: summary.text }],
        details: { file: rel, passed: summary.passed, failed: summary.failed, total: summary.total },
      };
    },
  });

  const findTestable = defineTool({
    name: "find_testable",
    label: "Find testable code",
    description:
      "Locate source for a path or module name and list exports plus whether a sibling test already mentions them. " +
      "With untested=true, list source files that have exports and no sibling test.",
    promptSnippet: "find_testable: locate source and exports, or list untested files",
    parameters: Type.Object({
      target: Type.Optional(Type.String({ description: "File, directory, or module name" })),
      untested: Type.Optional(Type.Boolean({ description: "List files with no sibling test" })),
      prefix: Type.Optional(Type.String({ description: "With untested: keep paths containing this prefix" })),
      limit: Type.Optional(Type.Number({ description: "With untested: max rows (default 15)" })),
    }),
    async execute(
      _id: string,
      params: { target?: string; untested?: boolean; prefix?: string; limit?: number },
      _signal: AbortSignal | undefined,
      _onUpdate: unknown,
      ctx: ToolCtx,
    ) {
      const options = {
        cwd: ctx.cwd,
        sourceRoots: config.sourceRoots,
        namingPattern: config.naming.pattern,
        framework: config.framework,
      };
      if (params.untested || !params.target) {
        const text = listUntested(options, Math.min(Math.max(params.limit ?? 15, 1), 50), params.prefix);
        return { content: [{ type: "text" as const, text }], details: undefined };
      }
      const found = describeTarget(options, params.target);
      if (found.skipped) skippedTargets.push(found.skipped);
      return { content: [{ type: "text" as const, text: found.text }], details: undefined };
    },
  });

  pi.registerTool(runTests);
  pi.registerTool(findTestable);

  pi.on("input", async (event) => {
    if (event.source !== "extension") {
      resetTracker(tracker);
      actions.clear();
      details.clear();
      violations.length = 0;
      skippedTargets.length = 0;
      stepsSinceRun = 0;
      wroteTest = false;
      existedBefore.clear();
      diagnostics.attempts = 0;
      diagnostics.firstGreenAt = undefined;
      diagnostics.stopReason = undefined;
      diagnostics.rawStopReason = undefined;
      diagnostics.errorMessage = undefined;
      diagnostics.lastToolError = undefined;
      diagnostics.startedAt = Date.now();
      redundantGreen = 0;
      stopForDone = false;
    }
    return { action: "continue" as const };
  });

  pi.on("tool_call", async (event, ctx) => {
    if (event.toolName === "bash" || event.toolName === "powershell") {
      const reason = "BLOCKED: shell is disabled. Use run_tests to execute tests. Do not use node --check as a substitute.";
      violations.push({ tool: event.toolName, path: "", reason });
      return { block: true, reason };
    }
    if (event.toolName === "write" || event.toolName === "edit") {
      const raw = pathOf(event.input);
      const inside = staysInside(ctx.cwd, raw);
      if (!inside.ok) {
        violations.push({ tool: event.toolName, path: String(raw), reason: inside.reason ?? "outside project" });
        return { block: true, reason: inside.reason };
      }
      const abs = path.resolve(ctx.cwd, String(raw));
      const exists = fs.existsSync(abs);
      const rel = relToCwd(ctx.cwd, raw);
      if (rel && !existedBefore.has(rel)) existedBefore.set(rel, exists);
      const sessionCreated = event.toolName === "write" && rel !== null && actions.get(rel) === "created";
      const effectivePolicy = sessionCreated ? { ...policy, allowOverwrite: true } : policy;
      const decision = checkWrite(ctx.cwd, event.toolName, raw, exists, effectivePolicy);
      if (!decision.ok) {
        violations.push({ tool: event.toolName, path: String(raw), reason: decision.reason ?? "blocked" });
        if (ctx.hasUI) ctx.ui.notify(decision.reason ?? "blocked", "warning");
        return { block: true, reason: decision.reason };
      }
    } else if (event.toolName === "read") {
      const raw = pathOf(event.input);
      const decision = checkRead(ctx.cwd, raw);
      if (!decision.ok) {
        violations.push({ tool: event.toolName, path: String(raw), reason: decision.reason ?? "blocked" });
        return { block: true, reason: decision.reason };
      }
    }
    if (wroteTest && EXPLORATION.has(event.toolName)) {
      const targetRel = event.toolName === "read" ? relToCwd(ctx.cwd, pathOf(event.input)) : null;
      const readingOwnTest = targetRel !== null && (actions.has(targetRel) || tracker.edits.has(targetRel));
      if (!readingOwnTest) {
        if (stepsSinceRun >= config.maxStepsWithoutRun) {
          const pending = [...tracker.edits.keys()].filter((file) => {
            const run = tracker.runs.get(file);
            const editSeq = tracker.edits.get(file) ?? 0;
            return !run || run.seq < editSeq;
          });
          const target = pending[0] ?? "the test file";
          const reason =
            `BLOCKED: call run_tests on ${target} before more reading or rewriting. ` +
            `Write a short skeleton, run_tests, then append with edit. ` +
            `(${stepsSinceRun} steps since the last full run_tests, limit ${config.maxStepsWithoutRun})`;
          violations.push({ tool: event.toolName, path: pathOf(event.input), reason });
          persist();
          return { block: true, reason };
        }
        stepsSinceRun += 1;
      }
    }
    persist();
    return undefined;
  });

  pi.on("tool_result", async (event, ctx) => {
    if (event.isError) {
      const content = Array.isArray(event.content) ? event.content : [];
      const text = content.map((part) => (part.type === "text" ? part.text : "")).join("\n").slice(0, 600);
      diagnostics.lastToolError = `${event.toolName}: ${text || "tool failed"}`;
    }
    if ((event.toolName === "write" || event.toolName === "edit") && event.isError && stepsSinceRun > 0) {
      stepsSinceRun -= 1;
    }
    if ((event.toolName === "write" || event.toolName === "edit") && !event.isError) {
      const rel = relToCwd(ctx.cwd, pathOf(event.input));
      if (rel) {
        recordEdit(tracker, rel);
        if (!actions.has(rel)) actions.set(rel, existedBefore.get(rel) ? "edited" : "created");
        wroteTest = true;
      }
    }
    if (event.toolName === "run_tests" && !event.input?.only) stepsSinceRun = 0;
    persist();
    return undefined;
  });

  pi.on("agent_before_settle", async (event, ctx) => {
    if (event.outcome !== "completed" || event.continue) return undefined;
    const decision = settleDecision(tracker, settleOpts());
    if (decision.action === "nudge") {
      return {
        continue: true,
        entries: [{ type: "custom_message" as const, customType: "pi-test-subagent/settle", content: decision.message, display: true }],
      };
    }
    if (decision.action === "warn" && ctx.hasUI) ctx.ui.notify(decision.message, "warning");
    return undefined;
  });

  pi.on("message_end", async (event) => {
    const message = event.message as { role?: string; stopReason?: string; rawStopReason?: string; errorMessage?: string };
    if (message.role !== "assistant") return;
    diagnostics.attempts += 1;
    if (message.stopReason) diagnostics.stopReason = message.stopReason;
    if (message.rawStopReason) diagnostics.rawStopReason = message.rawStopReason;
    if (message.errorMessage) diagnostics.errorMessage = message.errorMessage;
    persist();
  });

  pi.on("agent_settled", async () => {
    persist();
    writeReport(
      config,
      buildReport({
        framework: config.framework,
        tracker,
        actions,
        details,
        violations,
        skippedTargets,
        retryBudget: config.retryBudget,
        expectations: config.expectations,
        requireEdits: config.requireEdits,
        diagnostics,
        finishedOverride: stopForDone ? "done" : undefined,
      }),
    );
  });
}

const EXPLORATION = new Set(["read", "grep", "find", "ls", "write", "edit"]);

function pathOf(input: unknown): string {
  if (input && typeof input === "object" && "path" in input) return String((input as { path?: unknown }).path ?? "");
  return "";
}

