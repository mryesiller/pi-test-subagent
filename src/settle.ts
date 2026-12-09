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
  /** Full runs whose result was not pass. */
  failedAttempts: number;
}

/** Extra green `run_tests` calls allowed after every edited file is already verified. The last one stops the agent. */
export const REDUNDANT_GREEN_CAP = 2;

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
  return { seq: 0, edits: new Map(), runs: new Map(), nudges: 0, failedAttempts: 0 };
}

export function resetTracker(t: Tracker): void {
  t.seq = 0;
  t.edits.clear();
  t.runs.clear();
  t.nudges = 0;
  t.failedAttempts = 0;
}

export function recordEdit(t: Tracker, rel: string): void {
  t.edits.set(rel, ++t.seq);
}

export function recordRun(t: Tracker, rel: string, passed: boolean, failed: number, total: number): void {
  const prev = t.runs.get(rel);
  if (!passed) t.failedAttempts += 1;
  t.runs.set(rel, { passed, failed, total, seq: ++t.seq, count: (prev?.count ?? 0) + 1 });
}

export function isReady(t: Tracker, opts: SettleOptions): boolean {
  return unmetLines(t, opts).length === 0;
}

export type RunAdmission =
  | { action: "execute" }
  | { action: "budget"; message: string }
  | { action: "done"; message: string; stop: boolean };

/**
 * Decide whether a full `run_tests` may execute.
 * `callsPerFile` (the configured budget) includes the first call. Calls after that cap are refused and not counted.
 * Once every edited file is already green, the call does not run the suite. The `cap`th such call asks the process to stop.
 */
export function admitFullRun(t: Tracker, file: string, opts: SettleOptions, redundantSoFar: number, cap = REDUNDANT_GREEN_CAP): RunAdmission {
  if (isReady(t, opts)) {
    const next = redundantSoFar + 1;
    const stop = next >= cap;
    const message = stop
      ? "RESULT: DONE  every edited file already passed. Stop calling tools and reply with the short summary."
      : "RESULT: DONE  every edited file already passed and nothing changed since. Do not call run_tests again. Finish with the short summary.";
    return { action: "done", message, stop };
  }
  const run = t.runs.get(file);
  const editSeq = t.edits.get(file);
  if (run && editSeq !== undefined && run.seq >= editSeq && run.count >= opts.retryBudget) {
    return {
      action: "budget",
      message:
        `RESULT: STOP  ${file}  used ${run.count}/${opts.retryBudget} full run_tests calls ` +
        `(the cap includes the first call; retries after the first: ${Math.max(0, run.count - 1)}). ` +
        `Do not call run_tests again. Finish and report the failures.`,
    };
  }
  return { action: "execute" };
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
      `(reminder ${t.nudges}/${opts.maxNudges}, ${opts.retryBudget} full run_tests calls per file including the first)`,
  };
}
