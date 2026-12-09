import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { applyUnverifiedCleanup } from "./cleanup.js";
import { DEFAULT_MAX_TOKENS } from "./config.js";
import { buildAppend, buildUserPrompt, type TaskKind } from "./prompt.js";
import { buildReport, formatReport } from "./report.js";
import { emptyDiagnostics, readSession, trackerFromSession, type SessionState } from "./session.js";
import { newTracker } from "./settle.js";
import { clip, killProcessTree } from "./process.js";
import type { AgentReport, ResolvedConfig, ResolvedModel } from "./types.js";

/** Success. */
export const EXIT_OK = 0;
/** The run finished and the report is not ok. */
export const EXIT_FAILURE = 1;
/** Config or usage error. Set by the CLI, not by `launch`. */
export const EXIT_USAGE = 2;
/** Our wall-clock or idle timeout killed the child. Not 143 (SIGTERM). */
export const EXIT_TIMEOUT = 3;

export function exitCodeForRun(ok: boolean, timedOut: boolean): number {
  if (ok) return EXIT_OK;
  if (timedOut) return EXIT_TIMEOUT;
  return EXIT_FAILURE;
}

export interface LaunchRequest {
  kind: TaskKind;
  arg: string;
  print: boolean;
  /** Whole-process timeout. Overrides `config.runTimeoutMs` when set by the CLI. */
  timeoutMs: number;
  /** Overrides `config.idleTimeoutMs`. `0` disables the idle limit. */
  idleTimeoutMs?: number;
  dryRun?: boolean;
}

export interface LaunchResult {
  exitCode: number;
  report: AgentReport | null;
  human: string;
  modelText: string;
  argv: string[];
  runtimeDir?: string;
}

export function packageRoot(): string {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 5; i++) {
    if (fs.existsSync(path.join(dir, "package.json")) && fs.existsSync(path.join(dir, "assets", "SYSTEM.md"))) return dir;
    dir = path.dirname(dir);
  }
  throw new Error("Cannot find the pi-test-subagent package root (assets/SYSTEM.md).");
}

export function extensionEntry(): string {
  const root = packageRoot();
  const dist = path.join(root, "dist", "extension", "index.js");
  const src = path.join(root, "src", "extension", "index.ts");
  if (fs.existsSync(dist)) return dist;
  if (fs.existsSync(src)) return src;
  throw new Error("pi-test-subagent extension entry is missing. Run npm run build.");
}

export function piCliPath(): string {
  const entry = fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"));
  const cli = path.join(path.dirname(entry), "bundle", "cli.js");
  if (!fs.existsSync(cli)) throw new Error(`pi CLI not found at ${cli}`);
  return cli;
}

export function buildArgv(config: ResolvedConfig, request: LaunchRequest, runtimeDir: string): { argv: string[]; prompt: string } {
  const root = packageRoot();
  const prompt = buildUserPrompt(request.kind, request.arg);
  const appendFile = path.join(runtimeDir, "APPEND_SYSTEM.md");
  const argv = [
    piCliPath(),
    "--no-approve",
    "--no-context-files",
    "--no-mcp",
    "--no-extensions",
    "-e",
    extensionEntry(),
    "--no-skills",
    "--skill",
    path.join(root, "assets", "skills"),
    "--no-prompt-templates",
    "--prompt-template",
    path.join(root, "assets", "prompts"),
    "--no-themes",
    "--tools",
    "read,write,edit,grep,find,ls,run_tests,find_testable",
    "--system-prompt",
    path.join(root, "assets", "SYSTEM.md"),
    "--append-system-prompt",
    appendFile,
    "--thinking",
    config.thinking,
  ];
  for (const dir of config.skillDirs) argv.push("--skill", dir);
  for (const dir of config.promptDirs) argv.push("--prompt-template", dir);
  if (config.model?.provider && config.model.id) argv.push("--model", `${config.model.provider}/${config.model.id}`);
  if (request.print) argv.push("--print");
  if (prompt) argv.push(prompt);
  return { argv, prompt };
}

export async function launch(config: ResolvedConfig, request: LaunchRequest): Promise<LaunchResult> {
  if (!request.dryRun && !config.model) {
    throw new Error(
      "No model configured. Pass --model provider/id, set PI_TEST_SUBAGENT_MODEL, or set model in ~/.pi-test-subagent/config.json or the project profile.",
    );
  }
  const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-test-subagent-"));
  const agentDir = path.join(runtimeDir, "agent");
  const reportFile = path.join(runtimeDir, "report.json");
  const stateFile = path.join(runtimeDir, "state.json");
  fs.mkdirSync(agentDir, { recursive: true });
  fs.writeFileSync(path.join(runtimeDir, "APPEND_SYSTEM.md"), buildAppend(config));
  fs.writeFileSync(path.join(agentDir, "settings.json"), JSON.stringify(agentSettings(), null, 2));
  fs.writeFileSync(path.join(agentDir, "models.json"), JSON.stringify(modelsJson(config.model), null, 2));
  const configFile = path.join(runtimeDir, "resolved.json");
  fs.writeFileSync(configFile, JSON.stringify(config, null, 2));
  const { argv } = buildArgv(config, request, runtimeDir);

  if (request.dryRun) {
    if (process.env.PI_TEST_SUBAGENT_KEEP !== "1") fs.rmSync(runtimeDir, { recursive: true, force: true });
    return { exitCode: 0, report: null, human: "dry-run", modelText: "", argv };
  }

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PI_CODING_AGENT_DIR: agentDir,
    PI_CODING_AGENT_SESSION_DIR: path.join(runtimeDir, "sessions"),
    PI_OFFLINE: "1",
    PI_SKIP_VERSION_CHECK: "1",
    PI_TELEMETRY: "0",
    PI_TEST_SUBAGENT_CONFIG: configFile,
    PI_TEST_SUBAGENT_REPORT: reportFile,
    PI_TEST_SUBAGENT_STATE: stateFile,
  };

  const idleTimeoutMs = request.idleTimeoutMs ?? config.idleTimeoutMs;
  const result = await runPi(argv, config.projectRoot, env, request.print, request.timeoutMs, idleTimeoutMs, stateFile);
  const written = readReport(reportFile);
  const state = readSession(stateFile);
  let report = finalizeReport(config, written, state, result, request.timeoutMs, idleTimeoutMs);
  report = applyUnverifiedCleanup(config.projectRoot, report, config.cleanupUnverified);
  const human = formatReport(report);
  if (process.env.PI_TEST_SUBAGENT_KEEP !== "1") fs.rmSync(runtimeDir, { recursive: true, force: true });
  return { exitCode: exitCodeForRun(report.ok, result.timedOut), report, human, modelText: result.stdout.trim(), argv };
}

export function finalizeReport(
  config: ResolvedConfig,
  written: AgentReport | null,
  state: SessionState | null,
  result: { timedOut: boolean; idle: boolean; stderr: string },
  timeoutMs: number,
  idleTimeoutMs: number,
): AgentReport {
  if (!result.timedOut && written) return written;
  const note = result.timedOut
    ? result.idle
      ? `No progress for ${Math.round(idleTimeoutMs / 1000)}s (no tokens and no tool activity).`
      : `Wall-clock limit of ${Math.round(timeoutMs / 1000)}s was reached.`
    : `pi exited without a report. ${clip(result.stderr.trim(), 500)}`.trim();
  const session = state ?? {
    version: 1 as const,
    edits: [],
    runs: [],
    actions: [],
    details: [],
    violations: [],
    skippedTargets: [],
    diagnostics: emptyDiagnostics(),
  };
  return buildReport({
    framework: config.framework,
    tracker: state ? trackerFromSession(session) : newTracker(),
    actions: new Map(session.actions),
    details: new Map(session.details),
    violations: session.violations,
    skippedTargets: session.skippedTargets,
    retryBudget: config.retryBudget,
    expectations: config.expectations,
    requireEdits: config.requireEdits,
    diagnostics: session.diagnostics,
    finishedOverride: "timeout",
    outcomeNote: note,
  });
}

function readReport(file: string): AgentReport | null {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as AgentReport;
  } catch {
    return null;
  }
}

function agentSettings(): Record<string, unknown> {
  return {
    defaultThinkingLevel: "off",
    defaultTools: ["read", "write", "edit", "grep", "find", "ls", "run_tests", "find_testable"],
    extensions: ["-builtin:mcp", "-builtin:codemode", "-builtin:tool-search"],
    enableSkillCommands: true,
    quietStartup: true,
    compaction: { enabled: true, reserveTokens: 8192, keepRecentTokens: 16000 },
    retry: { enabled: true, maxRetries: 2 },
  };
}

export function modelsJson(model?: ResolvedModel): { providers: Record<string, unknown> } {
  if (!model?.baseUrl) return { providers: {} };
  const apiKey = model.apiKeyRef ?? "local";
  const entry: Record<string, unknown> = {};
  if (model.baseUrl) entry.baseUrl = expandEnv(model.baseUrl);
  if (model.api) entry.api = model.api;
  if (apiKey) entry.apiKey = apiKey;
  if (model.compat && Object.keys(model.compat).length > 0) entry.compat = model.compat;
  entry.models = [
    {
      id: model.id,
      name: model.name ?? model.id,
      reasoning: model.reasoning ?? false,
      contextWindow: model.contextWindow ?? 32768,
      maxTokens: model.maxTokens ?? DEFAULT_MAX_TOKENS,
    },
  ];
  return { providers: { [model.provider]: entry } };
}

function expandEnv(value: string): string {
  return value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g, (_full, braced: string | undefined, bare: string | undefined) => {
    const name = braced || bare || "";
    const found = process.env[name];
    if (!found) throw new Error(`Environment variable ${name} is not set (referenced by the model base URL).`);
    return found;
  });
}

function runPi(
  argv: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  capture: boolean,
  timeoutMs: number,
  idleTimeoutMs: number,
  stateFile: string,
): Promise<{ code: number | null; stdout: string; stderr: string; timedOut: boolean; idle: boolean }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, argv, {
      cwd,
      env,
      detached: true,
      stdio: capture ? ["ignore", "pipe", "pipe"] : "inherit",
    });
    let stdout = "";
    let stderr = "";
    let lastProgress = Date.now();
    let timedOut = false;
    let idle = false;
    let settled = false;
    let killTimer: NodeJS.Timeout | undefined;
    const mark = () => {
      lastProgress = Date.now();
    };
    const stop = (kind: "wall" | "idle") => {
      if (settled || timedOut) return;
      timedOut = true;
      idle = kind === "idle";
      killProcessTree(child.pid, "SIGTERM");
      killTimer = setTimeout(() => killProcessTree(child.pid, "SIGKILL"), 1500);
    };
    if (capture && child.stdout && child.stderr) {
      child.stdout.on("data", (chunk) => {
        stdout += chunk;
        mark();
      });
      child.stderr.on("data", (chunk) => {
        stderr += chunk;
      });
    }
    const idleTimer =
      capture && idleTimeoutMs > 0
        ? setInterval(() => {
            try {
              const stamp = fs.statSync(stateFile).mtimeMs;
              if (stamp > lastProgress) lastProgress = stamp;
            } catch {
              // The extension has not written state yet.
            }
            if (Date.now() - lastProgress >= idleTimeoutMs) stop("idle");
          }, 1000)
        : undefined;
    const timer = setTimeout(() => stop("wall"), timeoutMs);
    const finish = (code: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      if (idleTimer) clearInterval(idleTimer);
      resolve({ code, stdout, stderr, timedOut, idle });
    };
    child.on("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      if (idleTimer) clearInterval(idleTimer);
      reject(error);
    });
    child.on("close", (code) => finish(code));
  });
}
