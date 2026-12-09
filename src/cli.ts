#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { ConfigError, loadConfig, projectConfigDir } from "./config.js";
import { launch } from "./launch.js";
import { startMcpServer } from "./mcp.js";
import type { TaskKind } from "./prompt.js";
import type { Profile } from "./types.js";

interface Args {
  command: "run" | "mcp" | "init" | "help";
  kind: TaskKind;
  arg: string;
  root: string;
  print: boolean;
  json: boolean;
  dryRun: boolean;
  configFile?: string;
  timeoutMs?: number;
  idleTimeoutMs?: number;
  cli: Profile;
}

const HELP = `pi-test-subagent — write unit tests with the pi coding agent

Usage:
  pi-test-subagent [options] [target]
  pi-test-subagent file <source>
  pi-test-subagent fix <test-file>
  pi-test-subagent gaps <target>
  pi-test-subagent next [prefix]
  pi-test-subagent mcp
  pi-test-subagent init

Options:
  --root <dir>            Project root (default: cwd)
  --model <provider/id>   Model override (wins over the project profile)
  --framework <name>      auto | vitest | jest | node:test | pytest
  --runner <command>      Runner prefix, e.g. "pnpm exec vitest"
  --config <file>         Extra profile JSON (above the project profile, below flags)
  --retry-budget <n>      Full test runs per file (default 4)
  --min-tests <n>         Minimum executed tests per file
  --max-tests <n>         Maximum executed tests per file (hard fail)
  --cleanup <mode>        mark (default) | delete | leave unverified files
  --print, -p             Run once and print the report
  --json                  Print the report JSON on stdout
  --dry-run               Print the pi argv and do not launch a model
  --timeout-ms <n>        Wall-clock limit (default 600000, or runTimeoutMs). Exit 3
  --idle-timeout-ms <n>   Print-mode silence limit (0 disables; default max(180000, test timeout + 60s)). Exit 3
  -h, --help

Config precedence: built-in defaults < ~/.pi-test-subagent/ < <root>/.pi-test-subagent/ < --config < flags and PI_TEST_SUBAGENT_* env.
`;

function main(): void {
  let args: Args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 2;
    return;
  }
  if (args.command === "help") {
    process.stdout.write(HELP);
    return;
  }
  if (args.command === "init") {
    initProfile(args.root);
    return;
  }
  if (args.command === "mcp") {
    startMcpServer().catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : error);
      process.exitCode = 1;
    });
    return;
  }
  run(args).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}

async function run(args: Args): Promise<void> {
  let config;
  try {
    config = loadConfig({
      projectRoot: args.root,
      configFile: args.configFile,
      cli: args.cli,
      cliReplacesModel: Boolean(args.cli.model?.provider),
    });
  } catch (error) {
    if (error instanceof ConfigError) {
      console.error(error.message);
      process.exitCode = 2;
      return;
    }
    throw error;
  }
  config.requireEdits = args.kind !== "free" || args.arg.trim().length > 0;
  const print = args.print || args.json || !process.stdout.isTTY;
  const result = await launch(config, {
    kind: args.kind,
    arg: args.arg,
    print,
    timeoutMs: args.timeoutMs ?? config.runTimeoutMs,
    idleTimeoutMs: args.idleTimeoutMs,
    dryRun: args.dryRun,
  });
  if (args.dryRun) {
    process.stdout.write(`${result.argv.join(" ")}\n`);
    return;
  }
  if (args.json) {
    process.stdout.write(`${JSON.stringify(result.report ?? { ok: false, human: result.human }, null, 2)}\n`);
  } else if (print) {
    process.stdout.write(`${result.human}\n`);
    if (result.modelText) process.stdout.write(`\n${result.modelText}\n`);
  }
  if (!result.report?.ok) process.exitCode = result.exitCode || 1;
}

function initProfile(root: string): void {
  const dir = projectConfigDir(root);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "config.json");
  if (!fs.existsSync(file)) {
    const starter = {
      framework: "auto",
      naming: { pattern: "{dir}/{name}.test.{ext}" },
      retryBudget: 4,
      expectations: { minTests: 3 },
    };
    fs.writeFileSync(file, `${JSON.stringify(starter, null, 2)}\n`);
  }
  const append = path.join(dir, "APPEND_SYSTEM.md");
  if (!fs.existsSync(append)) {
    fs.writeFileSync(append, "Add project facts here: where source lives, import style, and assertions to copy.\n");
  }
  process.stdout.write(`Wrote ${dir}\n`);
}

function parseArgs(argv: string[]): Args {
  const args: Args = {
    command: "run",
    kind: "free",
    arg: "",
    root: process.cwd(),
    print: false,
    json: false,
    dryRun: false,
    cli: {},
  };
  const positionals: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i] ?? "";
    const next = () => {
      const value = argv[++i];
      if (!value || value.startsWith("-")) throw new ConfigError(`Missing value for ${token}`);
      return value;
    };
    switch (token) {
      case "-h":
      case "--help":
        args.command = "help";
        break;
      case "--root":
        args.root = path.resolve(next());
        break;
      case "--model": {
        const model = next();
        const slash = model.indexOf("/");
        if (slash <= 0) throw new ConfigError("--model must be provider/model-id");
        args.cli.model = { ...(args.cli.model ?? {}), provider: model.slice(0, slash), id: model.slice(slash + 1) };
        break;
      }
      case "--framework":
        args.cli.framework = next() as Profile["framework"];
        break;
      case "--runner":
        args.cli.runner = next();
        break;
      case "--config":
        args.configFile = next();
        break;
      case "--retry-budget":
        args.cli.retryBudget = Number(next());
        break;
      case "--min-tests":
        args.cli.expectations = { ...(args.cli.expectations ?? {}), minTests: Number(next()) };
        break;
      case "--max-tests":
        args.cli.expectations = { ...(args.cli.expectations ?? {}), maxTests: Number(next()) };
        break;
      case "--cleanup":
        args.cli.cleanupUnverified = next() as Profile["cleanupUnverified"];
        break;
      case "--timeout-ms":
        args.timeoutMs = Number(next());
        if (!Number.isInteger(args.timeoutMs) || args.timeoutMs < 1) throw new ConfigError("--timeout-ms must be a positive integer");
        break;
      case "--idle-timeout-ms":
        args.idleTimeoutMs = Number(next());
        if (!Number.isInteger(args.idleTimeoutMs) || args.idleTimeoutMs < 0) throw new ConfigError("--idle-timeout-ms must be an integer >= 0");
        break;
      case "--print":
      case "-p":
        args.print = true;
        break;
      case "--json":
        args.json = true;
        break;
      case "--dry-run":
        args.dryRun = true;
        break;
      default:
        if (token.startsWith("-")) throw new ConfigError(`Unknown option ${token}`);
        positionals.push(token);
    }
  }
  const head = positionals[0];
  if (head === "mcp") args.command = "mcp";
  else if (head === "init") args.command = "init";
  else if (head === "help") args.command = "help";
  else if (head === "file" || head === "test") {
    args.kind = "test";
    args.arg = positionals.slice(1).join(" ");
  } else if (head === "fix") {
    args.kind = "fix";
    args.arg = positionals.slice(1).join(" ");
  } else if (head === "gaps") {
    args.kind = "gaps";
    args.arg = positionals.slice(1).join(" ");
  } else if (head === "next") {
    args.kind = "next";
    args.arg = positionals.slice(1).join(" ");
  } else if (positionals.length > 0) {
    args.kind = "test";
    args.arg = positionals.join(" ");
  }
  if ((args.kind === "test" || args.kind === "fix" || args.kind === "gaps") && args.command === "run" && !args.arg.trim() && (args.print || args.json)) {
    throw new ConfigError(`Missing target for ${args.kind}`);
  }
  return args;
}

main();
