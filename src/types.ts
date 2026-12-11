/** Resolved configuration after defaults, user, project, and CLI are merged. */
export type Framework = "vitest" | "jest" | "node:test" | "pytest";

export type FrameworkSetting = Framework | "auto";

export type ThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

export interface Naming {
  /** Tokens: `{dir}`, `{name}`, `{ext}`. Example: `{dir}/{name}.test.{ext}`. */
  pattern: string;
}

export interface Expectations {
  minTests?: number;
  maxTests?: number;
}

export interface ModelCompat {
  supportsDeveloperRole?: boolean;
  supportsReasoningEffort?: boolean;
}

/** Model block as stored in a profile. `apiKey` must be a `$ENV` / `!command` reference or a short dummy. */
export interface ModelProfile {
  provider: string;
  id: string;
  name?: string;
  baseUrl?: string;
  api?: "openai-completions" | "openai-responses" | "anthropic-messages" | "google-generative-ai";
  apiKey?: string;
  apiKeyEnv?: string;
  contextWindow?: number;
  maxTokens?: number;
  reasoning?: boolean;
  compat?: ModelCompat;
}

/** What the launcher and extension consume. Secrets stay as `$ENV` references. */
export interface ResolvedModel extends ModelProfile {
  /** Value written to models.json `apiKey` (`$ENV`, `!command`, or a dummy). */
  apiKeyRef?: string;
}

export interface Profile {
  framework?: FrameworkSetting;
  /** Command prefix that replaces the detected runner, e.g. `pnpm exec vitest`. */
  runner?: string;
  sourceRoots?: string[];
  naming?: Partial<Naming>;
  allowedWriteGlobs?: string[];
  extraDenyGlobs?: string[];
  requireTestLikeName?: boolean;
  allowOverwrite?: boolean;
  retryBudget?: number;
  settleNudges?: number;
  expectations?: Expectations;
  testTimeoutMs?: number;
  /** Wall-clock limit for one agent run. CLI `--timeout-ms` overrides it. */
  runTimeoutMs?: number;
  /** Print-mode limit with no stdout and no tool activity. `0` disables it. */
  idleTimeoutMs?: number;
  /** Tool calls allowed after a test write before `run_tests` is required again. */
  maxStepsWithoutRun?: number;
  /** What to do with test files that never passed `run_tests`. */
  cleanupUnverified?: CleanupMode;
  model?: Partial<ModelProfile>;
  thinking?: ThinkingLevel;
}

export interface ResolvedConfig {
  projectRoot: string;
  framework: Framework;
  runner?: string;
  sourceRoots: string[];
  naming: Naming;
  allowedWriteGlobs: string[];
  extraDenyGlobs: string[];
  requireTestLikeName: boolean;
  allowOverwrite: boolean;
  retryBudget: number;
  settleNudges: number;
  expectations: Expectations;
  testTimeoutMs: number;
  runTimeoutMs: number;
  idleTimeoutMs: number;
  maxStepsWithoutRun: number;
  cleanupUnverified: CleanupMode;
  model?: ResolvedModel;
  thinking: ThinkingLevel;
  /** When true, the agent must create or edit a test file before it can finish. */
  requireEdits: boolean;
  /** Concatenated APPEND_SYSTEM.md contents, user then project then --config. */
  appendSystem: string;
  skillDirs: string[];
  promptDirs: string[];
  /** Layers that contributed, lowest precedence first. */
  layers: string[];
}

export interface GuardPolicy {
  allowedWriteGlobs: string[];
  extraDenyGlobs: string[];
  requireTestLikeName: boolean;
  allowOverwrite: boolean;
}

export interface GuardResult {
  ok: boolean;
  reason?: string;
}

export interface Violation {
  tool: string;
  path: string;
  reason: string;
}

export interface SkippedTarget {
  target: string;
  reason: string;
}

export type CleanupMode = "mark" | "delete" | "leave";

export type FinishedReason = "clean" | "done" | "failures" | "budget_exhausted" | "unverified" | "no_edits" | "timeout";

/** Model and tool facts collected during the run. `notes` is filled in when the report is built. */
export interface Diagnostics {
  attempts: number;
  startedAt: number;
  firstGreenAt?: number;
  stopReason?: string;
  rawStopReason?: string;
  errorMessage?: string;
  lastToolError?: string;
  notes: string[];
}

export interface Reliability {
  /** Assistant responses, including ones that only called tools. */
  attempts: number;
  /** Full `run_tests` calls that actually executed (a name filter does not count). */
  testRuns: number;
  /** How many of `testRuns` did not pass. This is not the per-file cap. */
  failedAttempts: number;
  /** Milliseconds from start until the first full green run, or null. */
  timeToFirstGreenMs: number | null;
  durationMs: number;
  stopReason?: string;
}

export interface FileReport {
  path: string;
  action: "created" | "edited";
  result: "pass" | "fail" | "not_run" | "error";
  passed: number;
  failed: number;
  skipped: number;
  total: number;
  runs: number;
  warnings: string[];
}

export interface AgentReport {
  version: 1;
  ok: boolean;
  finished: FinishedReason;
  framework: string;
  files: FileReport[];
  totals: { files: number; passed: number; failed: number; skipped: number };
  skippedTargets: SkippedTarget[];
  violationsBlocked: Violation[];
  /**
   * Cap on full `run_tests` calls per file, including the first.
   * `maxCallsOnFile` is the most any one file used. `retriesAfterFirst` is `max(0, maxCallsOnFile - 1)`.
   * A further full call is refused once a file reaches `callsPerFile`, so `maxCallsOnFile` cannot pass the cap.
   */
  runBudget: { callsPerFile: number; maxCallsOnFile: number; retriesAfterFirst: number };
  expectations: { minTests?: number; maxTests?: number; met: boolean; notes: string[] };
  diagnostics: Diagnostics;
  reliability: Reliability;
  /** Present after the launcher applies the unverified-file policy. */
  cleanup?: { mode: CleanupMode; marked: string[]; deleted: string[] };
}

export interface RunSummary {
  text: string;
  passed: boolean;
  failed: number;
  passedCount: number;
  skipped: number;
  total: number;
  warnings: string[];
}

export interface LintWarning {
  code: "only" | "snapshot" | "tautology" | "no-assert" | "weak" | "probe";
  message: string;
}
