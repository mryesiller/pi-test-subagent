export interface RunRecord {
  passed: boolean;
  failed: number;
  total: number;
  seq: number;
  /** Full-file runs (a name filter does not count). */
  count: number;
}

export interface Tracker {
  seq: number;
  edits: Map<string, number>;
  runs: Map<string, RunRecord>;
  nudges: number;
}

export interface SettleOptions {
  maxNudges: number;
  retryBudget: number;
  minTests?: number;
  maxTests?: number;
  requireEdits: boolean;
}

export type SettleDecision =
  | { action: "allow" }
  | { action: "nudge"; message: string }
  | { action: "warn"; message: string };

export function newTracker(): Tracker {
  return { seq: 0, edits: new Map(), runs: new Map(), nudges: 0 };
}

export function resetTracker(t: Tracker): void {
  t.seq = 0;
  t.edits.clear();
  t.runs.clear();
  t.nudges = 0;
}

export function recordEdit(t: Tracker, rel: string): void {
  t.edits.set(rel, ++t.seq);
}

export function recordRun(t: Tracker, rel: string, passed: boolean, failed: number, total: number): void {
  const prev = t.runs.get(rel);
  t.runs.set(rel, { passed, failed, total, seq: ++t.seq, count: (prev?.count ?? 0) + 1 });
}

function unmetLines(t: Tracker, opts: SettleOptions): { line: string; actionable: boolean }[] {
  const out: { line: string; actionable: boolean }[] = [];
  if (opts.requireEdits && t.edits.size === 0) {
    out.push({ line: "no test file was written or edited yet", actionable: true });
  }
  for (const [file, editSeq] of t.edits) {
    const run = t.runs.get(file);
    if (!run || run.seq < editSeq) {
      out.push({ line: `${file}: edited but run_tests was not run afterwards`, actionable: true });
      continue;
    }
    if (!run.passed) {
      const exhausted = run.count >= opts.retryBudget;
      out.push({
        line: exhausted
          ? `${file}: still failing after ${run.count} runs (budget ${opts.retryBudget})`
          : `${file}: last run_tests did not PASS (${run.failed} failing, run ${run.count}/${opts.retryBudget})`,
        actionable: !exhausted,
      });
      continue;
    }
    if (opts.minTests !== undefined && run.total < opts.minTests) {
      out.push({
        line: `${file}: only ${run.total} tests ran; this profile expects at least ${opts.minTests}`,
        actionable: true,
      });
    }
    if (opts.maxTests !== undefined && run.total > opts.maxTests) {
      out.push({
        line: `${file}: ${run.total} tests ran; this profile allows at most ${opts.maxTests}. Delete cases until you are within the limit, then run_tests again.`,
        actionable: true,
      });
    }
  }
  return out;
}

export function settleDecision(t: Tracker, opts: SettleOptions): SettleDecision {
  const unmet = unmetLines(t, opts);
  if (unmet.length === 0) return { action: "allow" };
  const actionable = unmet.some((u) => u.actionable);
  if (!actionable || t.nudges >= opts.maxNudges) {
    return {
      action: "warn",
      message: `pi-test-subagent: ended with unfinished work:\n${unmet.map((u) => u.line).join("\n")}`,
    };
  }
  t.nudges++;
  return {
    action: "nudge",
    message:
      `You are not done.\n- ${unmet.map((u) => u.line).join("\n- ")}\n` +
      `Call run_tests on each file (no name filter). If a test is wrong, fix the test. ` +
      `If the source looks buggy, skip that test and add \`BUG?: expected X, got Y\`. ` +
      `Do not copy the received value into the expectation. ` +
      `(reminder ${t.nudges}/${opts.maxNudges}, retry budget ${opts.retryBudget} full runs per file)`,
  };
}
