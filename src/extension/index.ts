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
}
import { runTestFile } from "../adapters.js";
import { describeTarget, listUntested } from "../discover.js";
import { checkRead, checkWrite, policyFromConfig, relToCwd, staysInside } from "../guard.js";
import { buildReport } from "../report.js";
import { newTracker, recordEdit, recordRun, resetTracker, settleDecision } from "../settle.js";
import type { ResolvedConfig, SkippedTarget, Violation } from "../types.js";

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
  const details = new Map<string, { warnings: string[]; passedCount: number; skipped: number; error?: boolean }>();
  const violations: Violation[] = [];
  const skippedTargets: SkippedTarget[] = [];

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
      const decision = checkWrite(ctx.cwd, event.toolName, raw, exists, policy);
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
    return undefined;
  });

  pi.on("tool_result", async (event, ctx) => {
    if ((event.toolName === "write" || event.toolName === "edit") && !event.isError) {
      const rel = relToCwd(ctx.cwd, pathOf(event.input));
      if (rel) {
        recordEdit(tracker, rel);
        actions.set(rel, event.toolName === "write" ? "created" : "edited");
      }
    }
    return undefined;
  });

  pi.on("agent_before_settle", async (event, ctx) => {
    if (event.outcome !== "completed" || event.continue) return undefined;
    const decision = settleDecision(tracker, {
      maxNudges: config.settleNudges,
      retryBudget: config.retryBudget,
      minTests: config.expectations.minTests,
      requireEdits: config.requireEdits,
    });
    if (decision.action === "nudge") {
      return {
        continue: true,
        entries: [{ type: "custom_message" as const, customType: "pi-test-subagent/settle", content: decision.message, display: true }],
      };
    }
    if (decision.action === "warn" && ctx.hasUI) ctx.ui.notify(decision.message, "warning");
    return undefined;
  });

  pi.on("agent_settled", async () => {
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
      }),
    );
  });
}

function pathOf(input: unknown): string {
  if (input && typeof input === "object" && "path" in input) return String((input as { path?: unknown }).path ?? "");
  return "";
}

