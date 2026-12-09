import type { AgentReport, Expectations, FileReport, FinishedReason, RunSummary, SkippedTarget, Violation } from "./types.js";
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
  if (input.expectations.minTests !== undefined) {
    for (const file of files) {
      if (file.total < input.expectations.minTests) {
        expectationsMet = false;
        notes.push(`${file.path}: ${file.total} tests < minTests ${input.expectations.minTests}`);
      }
    }
  }
  if (input.expectations.maxTests !== undefined) {
    for (const file of files) {
      if (file.total > input.expectations.maxTests) {
        notes.push(`${file.path}: ${file.total} tests > maxTests ${input.expectations.maxTests}`);
      }
    }
  }

  const finished = finishReason(files, input);
  const ok = finished === "clean" && expectationsMet && (!input.requireEdits || files.length > 0);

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
    retries: { budget: input.retryBudget, maxUsed },
    expectations: {
      minTests: input.expectations.minTests,
      maxTests: input.expectations.maxTests,
      met: expectationsMet,
      notes,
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

function finishReason(files: FileReport[], input: ReportInput): FinishedReason {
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
      `file ${file.path} [${file.action}] ${file.result} — passed ${file.passed}, failed ${file.failed}, skipped ${file.skipped}, runs ${file.runs}/${report.retries.budget}`,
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
  return lines.join("\n");
}

export function emptySummary(text: string): RunSummary {
  return { text, passed: false, failed: 1, passedCount: 0, skipped: 0, total: 0, warnings: [] };
}
