import type { AgentReport, Diagnostics, Expectations, FileReport, FinishedReason, RunSummary, SkippedTarget, Violation } from "./types.js";
import type { RunRecord, Tracker } from "./settle.js";

export interface ReportInput {
  framework: string;
  tracker: Tracker;
  actions: Map<string, "created" | "edited">;
  details: Map<string, { warnings: string[]; passedCount: number; skipped: number; error?: boolean }>;
  violations: Violation[];
  skippedTargets: SkippedTarget[];
  retryBudget: number;
  expectations: Expectations;
  requireEdits: boolean;
  /** In-progress diagnostics. `notes` is replaced when the report is built. */
  diagnostics?: Diagnostics;
  /** Forces the finished reason. Used when the process is killed or exits before settle. */
  finishedOverride?: FinishedReason;
  outcomeNote?: string;
}

export function buildReport(input: ReportInput): AgentReport {
  const files: FileReport[] = [];
  let maxUsed = 0;
  for (const [file, editSeq] of input.tracker.edits) {
    const run = input.tracker.runs.get(file);
    const detail = input.details.get(file);
    maxUsed = Math.max(maxUsed, run?.count ?? 0);
    files.push(fileReport(file, input.actions.get(file) ?? "edited", run, editSeq, detail));
  }

  const notes: string[] = [];
  let expectationsMet = true;
  if (files.length === 0) {
    expectationsMet = false;
    notes.push("no test file was created or edited");
  }
  if (input.expectations.minTests !== undefined) {
    if (files.length === 0) notes.push(`minTests ${input.expectations.minTests} was not reached`);
    for (const file of files) {
      if (file.total < input.expectations.minTests) {
        expectationsMet = false;
        notes.push(`${file.path}: ${file.total} tests < minTests ${input.expectations.minTests}`);
      }
    }
  }
  if (input.expectations.maxTests !== undefined) {
    for (const file of files) {
      if (file.result !== "not_run" && file.total > input.expectations.maxTests) {
        expectationsMet = false;
        notes.push(`${file.path}: ${file.total} tests > maxTests ${input.expectations.maxTests}`);
      }
    }
  }

  const finished = finishReason(files, input);
  const succeeded = finished === "clean" || finished === "done";
  const ok = succeeded && expectationsMet && (!input.requireEdits || files.length > 0);

  const diagnostics = explainDiagnostics(input.diagnostics, input.tracker.edits.size === 0, input.outcomeNote);
  const testRuns = files.reduce((sum, file) => sum + file.runs, 0);
  const maxCallsOnFile = maxUsed;
  const retriesAfterFirst = Math.max(0, maxCallsOnFile - 1);
  const startedAt = input.diagnostics?.startedAt ?? Date.now();

  const totals = files.reduce(
    (acc, file) => {
      acc.files += 1;
      acc.passed += file.passed;
      acc.failed += file.failed;
      acc.skipped += file.skipped;
      return acc;
    },
    { files: 0, passed: 0, failed: 0, skipped: 0 },
  );

  return {
    version: 1,
    ok,
    finished,
    framework: input.framework,
    files,
    totals,
    skippedTargets: input.skippedTargets,
    violationsBlocked: input.violations,
    runBudget: { callsPerFile: input.retryBudget, maxCallsOnFile, retriesAfterFirst },
    expectations: {
      minTests: input.expectations.minTests,
      maxTests: input.expectations.maxTests,
      met: expectationsMet,
      notes,
    },
    diagnostics,
    reliability: {
      attempts: input.diagnostics?.attempts ?? 0,
      testRuns,
      failedAttempts: input.tracker.failedAttempts,
      timeToFirstGreenMs: input.diagnostics?.firstGreenAt !== undefined ? input.diagnostics.firstGreenAt - startedAt : null,
      durationMs: Math.max(0, Date.now() - startedAt),
      stopReason: input.diagnostics?.stopReason,
    },
  };
}

function fileReport(
  file: string,
  action: "created" | "edited",
  run: RunRecord | undefined,
  editSeq: number,
  detail: { warnings: string[]; passedCount: number; skipped: number; error?: boolean } | undefined,
): FileReport {
  let result: FileReport["result"] = "not_run";
  if (run && run.seq >= editSeq) {
    if (detail?.error) result = "error";
    else result = run.passed ? "pass" : "fail";
  }
  return {
    path: file,
    action,
    result,
    passed: result === "not_run" ? 0 : (detail?.passedCount ?? (run?.passed ? run.total : 0)),
    failed: run && run.seq >= editSeq ? run.failed : 0,
    skipped: detail?.skipped ?? 0,
    total: run && run.seq >= editSeq ? run.total : 0,
    runs: run?.count ?? 0,
    warnings: detail?.warnings ?? [],
  };
}

function explainDiagnostics(diagnostics: Diagnostics | undefined, noEdits: boolean, outcomeNote?: string): Diagnostics {
  const notes: string[] = [];
  if (outcomeNote) notes.push(outcomeNote);
  if (noEdits) {
    if (diagnostics?.stopReason === "length") {
      notes.push(
        "No test file was written because the model hit the output token limit (stopReason: length). The response was truncated. Raise maxTokens or write a shorter skeleton, then append with edit.",
      );
    } else if (diagnostics?.stopReason === "error") {
      notes.push(`No test file was written because the model request failed${diagnostics.errorMessage ? `: ${diagnostics.errorMessage}` : "."}`);
    } else if (diagnostics?.stopReason === "aborted") {
      notes.push("No test file was written because the model turn was aborted.");
    } else if (!outcomeNote) {
      notes.push("No test file was written. The model finished without a write or edit.");
    }
  } else if (diagnostics?.stopReason === "length") {
    notes.push("A model response was truncated (stopReason: length). The last write may be incomplete.");
  }
  if (diagnostics?.lastToolError) notes.push(`Last tool error: ${diagnostics.lastToolError}`);
  else if (diagnostics?.errorMessage && diagnostics.stopReason !== "error") notes.push(`Model error: ${diagnostics.errorMessage}`);
  return {
    attempts: diagnostics?.attempts ?? 0,
    startedAt: diagnostics?.startedAt ?? Date.now(),
    firstGreenAt: diagnostics?.firstGreenAt,
    stopReason: diagnostics?.stopReason,
    rawStopReason: diagnostics?.rawStopReason,
    errorMessage: diagnostics?.errorMessage,
    lastToolError: diagnostics?.lastToolError,
    notes,
  };
}

function finishReason(files: FileReport[], input: ReportInput): FinishedReason {
  if (input.finishedOverride) return input.finishedOverride;
  if (input.requireEdits && input.tracker.edits.size === 0) return "no_edits";
  if (files.some((f) => f.result === "not_run")) return "unverified";
  if (files.some((f) => (f.result === "fail" || f.result === "error") && f.runs >= input.retryBudget)) return "budget_exhausted";
  if (files.some((f) => f.result === "fail" || f.result === "error")) return "failures";
  return "clean";
}

export function formatReport(report: AgentReport): string {
  const lines: string[] = [];
  lines.push(`pi-test-subagent: ${report.ok ? "OK" : "NOT OK"} (${report.finished}, ${report.framework})`);
  if (report.files.length === 0) lines.push("files: none");
  for (const file of report.files) {
    lines.push(
      `file ${file.path} [${file.action}] ${file.result} — passed ${file.passed}, failed ${file.failed}, skipped ${file.skipped}, full calls ${file.runs}/${report.runBudget.callsPerFile}`,
    );
    for (const warning of file.warnings) lines.push(`  warning: ${warning}`);
  }
  lines.push(
    `totals: ${report.totals.files} files, ${report.totals.passed} passed, ${report.totals.failed} failed, ${report.totals.skipped} skipped`,
  );
  if (report.skippedTargets.length) {
    lines.push("skipped targets:");
    for (const target of report.skippedTargets) lines.push(`  ${target.target}: ${target.reason}`);
  } else {
    lines.push("skipped targets: none");
  }
  if (report.violationsBlocked.length) {
    lines.push(`rule violations blocked: ${report.violationsBlocked.length}`);
    for (const v of report.violationsBlocked.slice(0, 20)) lines.push(`  ${v.tool} ${v.path}: ${v.reason}`);
  } else {
    lines.push("rule violations blocked: none");
  }
  if (!report.expectations.met || report.expectations.notes.length) {
    lines.push(`expectations met: ${report.expectations.met}`);
    for (const note of report.expectations.notes) lines.push(`  ${note}`);
  }
  const reliability = report.reliability;
  if (reliability) {
    const green = reliability.timeToFirstGreenMs === null ? "n/a" : `${(reliability.timeToFirstGreenMs / 1000).toFixed(1)}s`;
    lines.push(
      `run budget: ${report.runBudget.callsPerFile} full calls/file including the first, max on one file ${report.runBudget.maxCallsOnFile}, retries after the first ${report.runBudget.retriesAfterFirst}`,
    );
    lines.push(
      `reliability: attempts ${reliability.attempts}, test runs ${reliability.testRuns}, failed attempts ${reliability.failedAttempts}, time to first green ${green}, stop ${reliability.stopReason ?? "n/a"}, duration ${(reliability.durationMs / 1000).toFixed(1)}s`,
    );
  }
  for (const note of report.diagnostics?.notes ?? []) lines.push(`cause: ${note}`);
  if (report.cleanup && (report.cleanup.marked.length || report.cleanup.deleted.length)) {
    lines.push(`unverified files (${report.cleanup.mode}): marked ${report.cleanup.marked.length}, deleted ${report.cleanup.deleted.length}`);
  }
  return lines.join("\n");
}

export function emptySummary(text: string): RunSummary {
  return { text, passed: false, failed: 1, passedCount: 0, skipped: 0, total: 0, warnings: [] };
}
