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

export type FinishedReason = "clean" | "failures" | "budget_exhausted" | "unverified" | "no_edits";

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
  retries: { budget: number; maxUsed: number };
  expectations: { minTests?: number; maxTests?: number; met: boolean; notes: string[] };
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
  code: "only" | "snapshot" | "tautology" | "no-assert" | "weak";
  message: string;
}
