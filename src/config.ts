import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { defaultNamingPattern } from "./naming.js";
import type {
  Expectations,
  Framework,
  FrameworkSetting,
  ModelProfile,
  Profile,
  ResolvedConfig,
  ResolvedModel,
  ThinkingLevel,
} from "./types.js";

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

export const DEFAULT_ALLOWED_GLOBS = [
  "**/*.test.ts",
  "**/*.test.tsx",
  "**/*.test.js",
  "**/*.test.jsx",
  "**/*.test.mjs",
  "**/*.test.cjs",
  "**/*.test.mts",
  "**/*.test.cts",
  "**/*.spec.ts",
  "**/*.spec.tsx",
  "**/*.spec.js",
  "**/*.spec.jsx",
  "**/*.spec.mjs",
  "**/*.spec.cjs",
  "**/test_*.py",
  "**/*_test.py",
];

const FRAMEWORKS = new Set<FrameworkSetting>(["auto", "vitest", "jest", "node:test", "pytest"]);
const THINKING = new Set<ThinkingLevel>(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);
const APIS = new Set(["openai-completions", "openai-responses", "anthropic-messages", "google-generative-ai"]);
const SECRET_RE = /^(sk-|sk-ant-|ghp_|github_pat_|xai-|AIza|r8_|hf_|tvly-)/i;

const TOP_KEYS = new Set([
  "framework",
  "runner",
  "testCommand",
  "sourceRoots",
  "naming",
  "allowedWriteGlobs",
  "extraDenyGlobs",
  "requireTestLikeName",
  "allowOverwrite",
  "retryBudget",
  "settleNudges",
  "expectations",
  "testTimeoutMs",
  "runTimeoutMs",
  "idleTimeoutMs",
  "maxStepsWithoutRun",
  "cleanupUnverified",
  "model",
  "thinking",
]);

export const DEFAULT_MAX_TOKENS = 32_768;
const CLEANUP = new Set(["mark", "delete", "leave"]);

export interface ConfigLayer {
  /** Label shown in diagnostics. */
  name: string;
  /** Directory that may contain APPEND_SYSTEM.md, skills/, prompts/. */
  dir?: string;
  profile?: Profile;
}

export interface LoadOptions {
  projectRoot: string;
  /** Explicit `--config` file. Applied above the project profile and below CLI flags. */
  configFile?: string;
  cli?: Profile;
  /** `--model` replaces provider/id and drops an inherited baseUrl. */
  cliReplacesModel?: boolean;
  /** Home override, mainly for tests. */
  homeDir?: string;
  /** When false, skip reading the user-global directory. */
  includeUser?: boolean;
}

export function userConfigDir(home = os.homedir()): string {
  if (process.env.PI_TEST_SUBAGENT_HOME) return path.resolve(process.env.PI_TEST_SUBAGENT_HOME);
  return path.join(home, ".pi-test-subagent");
}

export function projectConfigDir(projectRoot: string): string {
  return path.join(projectRoot, ".pi-test-subagent");
}

/**
 * Precedence (later wins): built-in defaults, user-global `~/.pi-test-subagent/`,
 * `<project>/.pi-test-subagent/`, `--config`, then CLI flags / env overrides.
 * Skill and prompt directories accumulate. APPEND_SYSTEM.md texts concatenate in the same order.
 * Scalar arrays such as `allowedWriteGlobs` are replaced, not concatenated, when a layer sets them.
 */
export function loadConfig(opts: LoadOptions): ResolvedConfig {
  if (opts.cli) opts = { ...opts, cli: validateProfile(opts.cli, "cli") };
  const root = path.resolve(opts.projectRoot);
  const layers: ConfigLayer[] = [{ name: "defaults", profile: {} }];

  if (opts.includeUser !== false) {
    const dir = opts.homeDir ? path.join(opts.homeDir, ".pi-test-subagent") : userConfigDir();
    const file = path.join(dir, "config.json");
    if (fs.existsSync(file)) layers.push({ name: "user", dir, profile: readProfile(file) });
    else if (fs.existsSync(dir)) layers.push({ name: "user", dir, profile: {} });
  }

  const projectDir = projectConfigDir(root);
  const projectFile = path.join(projectDir, "config.json");
  if (fs.existsSync(projectFile)) layers.push({ name: "project", dir: projectDir, profile: readProfile(projectFile) });
  else if (fs.existsSync(projectDir)) layers.push({ name: "project", dir: projectDir, profile: {} });

  if (opts.configFile) {
    const file = path.resolve(opts.configFile);
    layers.push({ name: "config", dir: path.dirname(file), profile: readProfile(file) });
  }

  const envProfile = profileFromEnv();
  if (envProfile) layers.push({ name: "env", profile: envProfile });
  if (opts.cli && Object.keys(opts.cli).length > 0) layers.push({ name: "cli", profile: opts.cli });

  let merged: Profile = {};
  for (const layer of layers) {
    if (layer.profile) merged = mergeProfile(merged, layer.profile);
  }
  merged = applyModelOverrides(merged, opts);

  const frameworkSetting: FrameworkSetting = merged.framework ?? "auto";
  const framework: Framework = frameworkSetting === "auto" ? detectFramework(root) : frameworkSetting;
  const pattern = merged.naming?.pattern || defaultNamingPattern(framework);
  const sourceRoots = (merged.sourceRoots && merged.sourceRoots.length > 0 ? merged.sourceRoots : detectSourceRoots(root)).map(
    (rel) => rel.replace(/\\/g, "/").replace(/\/$/, ""),
  );

  const model = resolveModel(merged.model);

  const appends: string[] = [];
  const skillDirs: string[] = [];
  const promptDirs: string[] = [];
  for (const layer of layers) {
    if (!layer.dir) continue;
    const append = path.join(layer.dir, "APPEND_SYSTEM.md");
    if (fs.existsSync(append)) appends.push(fs.readFileSync(append, "utf8").trim());
    const skills = path.join(layer.dir, "skills");
    if (fs.existsSync(skills)) skillDirs.push(skills);
    const prompts = path.join(layer.dir, "prompts");
    if (fs.existsSync(prompts)) promptDirs.push(prompts);
  }

  return {
    projectRoot: root,
    framework,
    runner: merged.runner,
    sourceRoots,
    naming: { pattern },
    allowedWriteGlobs: merged.allowedWriteGlobs ?? [...DEFAULT_ALLOWED_GLOBS],
    extraDenyGlobs: merged.extraDenyGlobs ?? [],
    requireTestLikeName: merged.requireTestLikeName ?? true,
    allowOverwrite: merged.allowOverwrite ?? false,
    retryBudget: merged.retryBudget ?? 4,
    settleNudges: merged.settleNudges ?? 3,
    expectations: merged.expectations ?? {},
    testTimeoutMs: merged.testTimeoutMs ?? 120_000,
    runTimeoutMs: merged.runTimeoutMs ?? 600_000,
    idleTimeoutMs: merged.idleTimeoutMs ?? Math.max(180_000, (merged.testTimeoutMs ?? 120_000) + 60_000),
    maxStepsWithoutRun: merged.maxStepsWithoutRun ?? 6,
    cleanupUnverified: merged.cleanupUnverified ?? "mark",
    model,
    thinking: merged.thinking ?? "off",
    requireEdits: false,
    appendSystem: appends.filter(Boolean).join("\n\n"),
    skillDirs,
    promptDirs,
    layers: layers.map((layer) => layer.name),
  };
}

export function readProfile(file: string): Profile {
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    throw new ConfigError(`Cannot read ${file}: ${error instanceof Error ? error.message : String(error)}`);
  }
  return validateProfile(parsed, file);
}

export function validateProfile(input: unknown, source = "config"): Profile {
  if (!isRecord(input)) throw new ConfigError(`${source}: config must be a JSON object`);
  for (const key of Object.keys(input)) {
    if (!TOP_KEYS.has(key)) throw new ConfigError(`${source}: unknown key "${key}"`);
  }
  const profile: Profile = {};
  if (input.framework !== undefined) {
    if (typeof input.framework !== "string" || !FRAMEWORKS.has(input.framework as FrameworkSetting)) {
      throw new ConfigError(`${source}: framework must be auto, vitest, jest, node:test, or pytest`);
    }
    profile.framework = input.framework as FrameworkSetting;
  }
  const runner = input.runner ?? input.testCommand;
  if (runner !== undefined) {
    if (typeof runner !== "string" || !runner.trim() || /[\n\r]/.test(runner)) {
      throw new ConfigError(`${source}: runner must be a single-line command`);
    }
    profile.runner = runner.trim();
  }
  if (input.sourceRoots !== undefined) profile.sourceRoots = stringList(input.sourceRoots, `${source}.sourceRoots`, true);
  if (input.naming !== undefined) profile.naming = validateNaming(input.naming, `${source}.naming`);
  if (input.allowedWriteGlobs !== undefined) profile.allowedWriteGlobs = stringList(input.allowedWriteGlobs, `${source}.allowedWriteGlobs`, false);
  if (input.extraDenyGlobs !== undefined) profile.extraDenyGlobs = stringList(input.extraDenyGlobs, `${source}.extraDenyGlobs`, false);
  if (input.requireTestLikeName !== undefined) profile.requireTestLikeName = bool(input.requireTestLikeName, `${source}.requireTestLikeName`);
  if (input.allowOverwrite !== undefined) profile.allowOverwrite = bool(input.allowOverwrite, `${source}.allowOverwrite`);
  if (input.retryBudget !== undefined) profile.retryBudget = positiveInt(input.retryBudget, `${source}.retryBudget`, 20);
  if (input.settleNudges !== undefined) profile.settleNudges = positiveInt(input.settleNudges, `${source}.settleNudges`, 10);
  if (input.expectations !== undefined) profile.expectations = validateExpectations(input.expectations, `${source}.expectations`);
  if (input.testTimeoutMs !== undefined) profile.testTimeoutMs = positiveInt(input.testTimeoutMs, `${source}.testTimeoutMs`, 600_000);
  if (input.runTimeoutMs !== undefined) profile.runTimeoutMs = positiveInt(input.runTimeoutMs, `${source}.runTimeoutMs`, 86_400_000);
  if (input.idleTimeoutMs !== undefined) profile.idleTimeoutMs = nonNegativeInt(input.idleTimeoutMs, `${source}.idleTimeoutMs`, 86_400_000);
  if (input.maxStepsWithoutRun !== undefined) profile.maxStepsWithoutRun = positiveInt(input.maxStepsWithoutRun, `${source}.maxStepsWithoutRun`, 100);
  if (input.cleanupUnverified !== undefined) {
    if (typeof input.cleanupUnverified !== "string" || !CLEANUP.has(input.cleanupUnverified)) {
      throw new ConfigError(`${source}: cleanupUnverified must be mark, delete, or leave`);
    }
    profile.cleanupUnverified = input.cleanupUnverified as Profile["cleanupUnverified"];
  }
  if (input.model !== undefined) profile.model = validateModel(input.model, `${source}.model`);
  if (input.thinking !== undefined) {
    if (typeof input.thinking !== "string" || !THINKING.has(input.thinking as ThinkingLevel)) {
      throw new ConfigError(`${source}: thinking must be off, minimal, low, medium, high, xhigh, or max`);
    }
    profile.thinking = input.thinking as ThinkingLevel;
  }
  return profile;
}

export function mergeProfile(base: Profile, over: Profile): Profile {
  const next: Profile = { ...base, ...defined(over) };
  if (over.naming) next.naming = { ...base.naming, ...over.naming };
  if (over.expectations) next.expectations = { ...base.expectations, ...over.expectations };
  if (over.model) next.model = { ...base.model, ...defined(over.model), compat: { ...base.model?.compat, ...over.model.compat } };
  return next;
}

function applyModelOverrides(merged: Profile, opts: LoadOptions): Profile {
  const envSelectsModel = Boolean(process.env.PI_TEST_SUBAGENT_MODEL);
  const envSetsBase = Boolean(process.env.PI_TEST_SUBAGENT_BASE_URL);
  if ((opts.cliReplacesModel || (envSelectsModel && !envSetsBase)) && merged.model) {
    merged = {
      ...merged,
      model: {
        provider: merged.model.provider,
        id: merged.model.id,
        name: merged.model.name,
        reasoning: merged.model.reasoning,
        contextWindow: merged.model.contextWindow,
        maxTokens: merged.model.maxTokens,
        compat: merged.model.compat,
      },
    };
  }
  return merged;
}

function profileFromEnv(): Profile | undefined {
  const profile: Profile = {};
  const modelEnv = process.env.PI_TEST_SUBAGENT_MODEL;
  if (modelEnv) {
    const slash = modelEnv.indexOf("/");
    if (slash <= 0 || slash === modelEnv.length - 1) {
      throw new ConfigError("PI_TEST_SUBAGENT_MODEL must be provider/model-id");
    }
    profile.model = { provider: modelEnv.slice(0, slash), id: modelEnv.slice(slash + 1) };
  }
  if (process.env.PI_TEST_SUBAGENT_BASE_URL) {
    profile.model = { ...(profile.model ?? {}), baseUrl: process.env.PI_TEST_SUBAGENT_BASE_URL };
  }
  if (process.env.PI_TEST_SUBAGENT_FRAMEWORK) {
    const value = process.env.PI_TEST_SUBAGENT_FRAMEWORK;
    if (!FRAMEWORKS.has(value as FrameworkSetting)) throw new ConfigError(`PI_TEST_SUBAGENT_FRAMEWORK invalid: ${value}`);
    profile.framework = value as FrameworkSetting;
  }
  return Object.keys(profile).length ? profile : undefined;
}

function resolveModel(model: Partial<ModelProfile> | undefined): ResolvedModel | undefined {
  if (!model || (!model.provider && !model.id && !model.baseUrl)) return undefined;
  const provider = model.provider || "local";
  const id = model.id || "local-model";
  let apiKeyRef: string | undefined;
  if (model.apiKeyEnv) apiKeyRef = `$${model.apiKeyEnv}`;
  else if (model.apiKey) apiKeyRef = model.apiKey;
  else if (model.baseUrl) apiKeyRef = "local";
  return {
    provider,
    id,
    name: model.name,
    baseUrl: model.baseUrl,
    api: model.api ?? (model.baseUrl ? "openai-completions" : undefined),
    apiKey: model.apiKey,
    apiKeyEnv: model.apiKeyEnv,
    apiKeyRef,
    contextWindow: model.contextWindow,
    maxTokens: model.maxTokens ?? DEFAULT_MAX_TOKENS,
    reasoning: model.reasoning,
    compat: model.compat,
  };
}

function validateModel(input: unknown, source: string): Partial<ModelProfile> {
  if (!isRecord(input)) throw new ConfigError(`${source} must be an object`);
  const allowed = new Set(["provider", "id", "name", "baseUrl", "api", "apiKey", "apiKeyEnv", "contextWindow", "maxTokens", "reasoning", "compat"]);
  for (const key of Object.keys(input)) if (!allowed.has(key)) throw new ConfigError(`${source}: unknown key "${key}"`);
  const model: Partial<ModelProfile> = {};
  if (input.provider !== undefined) model.provider = shortString(input.provider, `${source}.provider`);
  if (input.id !== undefined) model.id = shortString(input.id, `${source}.id`);
  if (input.name !== undefined) model.name = shortString(input.name, `${source}.name`);
  if (input.baseUrl !== undefined) {
    model.baseUrl = shortString(input.baseUrl, `${source}.baseUrl`);
    if (!/^https?:\/\//.test(model.baseUrl) && !model.baseUrl.startsWith("$")) {
      throw new ConfigError(`${source}.baseUrl must be an http(s) URL or $ENV reference`);
    }
  }
  if (input.api !== undefined) {
    if (typeof input.api !== "string" || !APIS.has(input.api)) throw new ConfigError(`${source}.api is not a supported pi API`);
    model.api = input.api as ModelProfile["api"];
  }
  if (input.apiKey !== undefined) {
    model.apiKey = shortString(input.apiKey, `${source}.apiKey`);
    assertNotRawSecret(model.apiKey, `${source}.apiKey`);
  }
  if (input.apiKeyEnv !== undefined) {
    model.apiKeyEnv = shortString(input.apiKeyEnv, `${source}.apiKeyEnv`);
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(model.apiKeyEnv)) throw new ConfigError(`${source}.apiKeyEnv must be an environment variable name`);
  }
  if (input.contextWindow !== undefined) model.contextWindow = positiveInt(input.contextWindow, `${source}.contextWindow`, 2_000_000);
  if (input.maxTokens !== undefined) model.maxTokens = positiveInt(input.maxTokens, `${source}.maxTokens`, 200_000);
  if (input.reasoning !== undefined) model.reasoning = bool(input.reasoning, `${source}.reasoning`);
  if (input.compat !== undefined) model.compat = validateCompat(input.compat, `${source}.compat`);
  return model;
}

function validateCompat(input: unknown, source: string): ModelProfile["compat"] {
  if (!isRecord(input)) throw new ConfigError(`${source} must be an object`);
  const allowed = new Set(["supportsDeveloperRole", "supportsReasoningEffort"]);
  for (const key of Object.keys(input)) if (!allowed.has(key)) throw new ConfigError(`${source}: unknown key "${key}"`);
  return {
    supportsDeveloperRole: input.supportsDeveloperRole === undefined ? undefined : bool(input.supportsDeveloperRole, `${source}.supportsDeveloperRole`),
    supportsReasoningEffort: input.supportsReasoningEffort === undefined ? undefined : bool(input.supportsReasoningEffort, `${source}.supportsReasoningEffort`),
  };
}

function validateNaming(input: unknown, source: string): Profile["naming"] {
  if (!isRecord(input)) throw new ConfigError(`${source} must be an object`);
  for (const key of Object.keys(input)) if (key !== "pattern") throw new ConfigError(`${source}: unknown key "${key}"`);
  if (typeof input.pattern !== "string" || !input.pattern.includes("{name}")) {
    throw new ConfigError(`${source}.pattern must be a string containing {name}`);
  }
  if (input.pattern.includes("..") || input.pattern.startsWith("/")) throw new ConfigError(`${source}.pattern must be a relative path template`);
  return { pattern: input.pattern };
}

function validateExpectations(input: unknown, source: string): Expectations {
  if (!isRecord(input)) throw new ConfigError(`${source} must be an object`);
  for (const key of Object.keys(input)) if (key !== "minTests" && key !== "maxTests") throw new ConfigError(`${source}: unknown key "${key}"`);
  const expectations: Expectations = {};
  if (input.minTests !== undefined) expectations.minTests = positiveInt(input.minTests, `${source}.minTests`, 500);
  if (input.maxTests !== undefined) expectations.maxTests = positiveInt(input.maxTests, `${source}.maxTests`, 500);
  if (expectations.minTests !== undefined && expectations.maxTests !== undefined && expectations.minTests > expectations.maxTests) {
    throw new ConfigError(`${source}: minTests cannot exceed maxTests`);
  }
  return expectations;
}

function assertNotRawSecret(value: string, source: string): void {
  if (value.startsWith("$") || value.startsWith("!")) return;
  if (SECRET_RE.test(value) || value.length > 48) {
    throw new ConfigError(`${source} looks like a raw API key. Use apiKeyEnv or a $ENV / !command reference.`);
  }
}

function stringList(input: unknown, source: string, roots: boolean): string[] {
  if (!Array.isArray(input) || input.some((item) => typeof item !== "string" || !item.trim())) {
    throw new ConfigError(`${source} must be an array of strings`);
  }
  return input.map((item) => {
    const value = String(item).trim().replace(/\\/g, "/");
    if (value.startsWith("/") || value.split("/").includes("..")) throw new ConfigError(`${source}: "${value}" must be a relative path without ..`);
    if (!roots && value.includes("\n")) throw new ConfigError(`${source}: invalid glob`);
    return value;
  });
}

function positiveInt(input: unknown, source: string, max: number): number {
  if (typeof input !== "number" || !Number.isInteger(input) || input < 1 || input > max) {
    throw new ConfigError(`${source} must be an integer from 1 to ${max}`);
  }
  return input;
}

function nonNegativeInt(input: unknown, source: string, max: number): number {
  if (typeof input !== "number" || !Number.isInteger(input) || input < 0 || input > max) {
    throw new ConfigError(`${source} must be an integer from 0 to ${max}`);
  }
  return input;
}

function bool(input: unknown, source: string): boolean {
  if (typeof input !== "boolean") throw new ConfigError(`${source} must be a boolean`);
  return input;
}

function shortString(input: unknown, source: string): string {
  if (typeof input !== "string" || !input.trim() || input.length > 300) throw new ConfigError(`${source} must be a short string`);
  return input.trim();
}

function defined<T extends object>(value: T): Partial<T> {
  const out: Partial<T> = {};
  for (const [key, item] of Object.entries(value)) {
    if (item !== undefined) (out as Record<string, unknown>)[key] = item;
  }
  return out;
}

function isRecord(input: unknown): input is Record<string, unknown> {
  return typeof input === "object" && input !== null && !Array.isArray(input);
}

export function detectFramework(cwd: string): Framework {
  const pkg = readPackage(cwd);
  const deps = { ...pkg.dependencies, ...pkg.devDependencies, ...pkg.peerDependencies };
  if (deps?.vitest || existsAny(cwd, ["vitest.config.ts", "vitest.config.js", "vitest.config.mjs", "vitest.config.mts", "vitest.config.cjs"])) {
    return "vitest";
  }
  if (deps?.jest || existsAny(cwd, ["jest.config.ts", "jest.config.js", "jest.config.mjs", "jest.config.cjs", "jest.config.json"])) {
    return "jest";
  }
  if (existsAny(cwd, ["pytest.ini", "conftest.py"]) || pyprojectHasPytest(cwd)) return "pytest";
  const script = String(pkg.scripts?.test ?? "");
  if (/\bvitest\b/.test(script)) return "vitest";
  if (/\bjest\b/.test(script)) return "jest";
  if (/\bpytest\b/.test(script)) return "pytest";
  if (/node\s+--test\b/.test(script)) return "node:test";
  if (fs.existsSync(path.join(cwd, "package.json"))) return "node:test";
  return "pytest";
}

export function detectSourceRoots(cwd: string): string[] {
  const roots: string[] = [];
  if (fs.existsSync(path.join(cwd, "lib"))) roots.push("lib");
  if (fs.existsSync(path.join(cwd, "src"))) roots.push("src");
  return roots.length > 0 ? roots : ["."];
}

function existsAny(cwd: string, names: string[]): boolean {
  return names.some((name) => fs.existsSync(path.join(cwd, name)));
}

function readPackage(cwd: string): { dependencies?: Record<string, string>; devDependencies?: Record<string, string>; peerDependencies?: Record<string, string>; scripts?: Record<string, string> } {
  const file = path.join(cwd, "package.json");
  if (!fs.existsSync(file)) return {};
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return {};
  }
}

function pyprojectHasPytest(cwd: string): boolean {
  const file = path.join(cwd, "pyproject.toml");
  if (!fs.existsSync(file)) return false;
  try {
    return /\[tool\.pytest/.test(fs.readFileSync(file, "utf8"));
  } catch {
    return false;
  }
}
