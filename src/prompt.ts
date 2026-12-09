import type { ResolvedConfig } from "./types.js";

export type TaskKind = "test" | "fix" | "gaps" | "next" | "free";

export function buildAppend(config: ResolvedConfig): string {
  const lines = [
    "PROJECT",
    `- Framework: ${config.framework}.`,
    config.runner ? `- Runner prefix: ${config.runner}` : "- Runner: the framework binary in this repo (or npx is not used; install it if run_tests says it is missing).",
    `- Test file naming pattern: ${config.naming.pattern} (tokens {dir} {name} {ext}).`,
    `- Source roots: ${config.sourceRoots.join(", ") || "."}.`,
    `- Retry budget: ${config.retryBudget} full run_tests calls per file.`,
    `- Allowed writes match test globs only. requireTestLikeName=${config.requireTestLikeName}.`,
  ];
  if (config.expectations.minTests !== undefined || config.expectations.maxTests !== undefined) {
    lines.push(
      `- Test count: at least ${config.expectations.minTests ?? "n/a"}, at most ${config.expectations.maxTests ?? "n/a"} executed tests per file you touch.`,
    );
  }
  lines.push("- Run tests only with run_tests. A filtered run does not verify the file.");
  if (config.appendSystem.trim()) {
    lines.push("", config.appendSystem.trim());
  }
  return lines.join("\n");
}

export function buildUserPrompt(kind: TaskKind, arg: string): string {
  const target = arg.trim();
  switch (kind) {
    case "test":
      return `Write unit tests for ${target}. Use find_testable, read the source, write or edit only the test file, then run_tests until RESULT: PASS.`;
    case "fix":
      return `Fix the failing tests in ${target}. run_tests first. Change tests only. Source bugs get a skip and a BUG? comment. Finish on RESULT: PASS.`;
    case "gaps":
      return `Add tests for behavior in ${target} that existing tests do not cover. Use find_testable, edit the existing test file when there is one, then run_tests until RESULT: PASS.`;
    case "next":
      return `Pick the best untested source file${target ? ` matching ${target}` : ""} via find_testable untested=true and write its tests. run_tests until RESULT: PASS.`;
    case "free":
      return target;
    default:
      return target;
  }
}
