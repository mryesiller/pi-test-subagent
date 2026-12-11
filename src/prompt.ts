import type { ResolvedConfig } from "./types.js";

export type TaskKind = "test" | "fix" | "gaps" | "next" | "free";

export function buildAppend(config: ResolvedConfig): string {
  const lines = [
    "PROJECT",
    `- Framework: ${config.framework}.`,
    config.runner ? `- Runner prefix: ${config.runner}` : "- Runner: the framework binary in this repo (or npx is not used; install it if run_tests says it is missing).",
    `- Test file naming pattern: ${config.naming.pattern} (tokens {dir} {name} {ext}).`,
    `- Source roots: ${config.sourceRoots.join(", ") || "."}.`,
    `- Run cap: ${config.retryBudget} full run_tests calls per file, including the first. Further full calls are refused and not counted. A call after every file is already green tells you to finish; it does not run the suite again.`,
    `- Allowed writes match test globs only. requireTestLikeName=${config.requireTestLikeName}.`,
  ];
  if (config.expectations.minTests !== undefined || config.expectations.maxTests !== undefined) {
    lines.push(
      `- Test count is a hard limit: at least ${config.expectations.minTests ?? "n/a"} and at most ${config.expectations.maxTests ?? "n/a"} executed tests per file. Going over maxTests fails the run even when every assertion passes. Delete cases until you are inside the limit.`,
    );
  }
  if (config.model?.maxTokens) {
    lines.push(`- Output limit: ${config.model.maxTokens} tokens. Write a short skeleton first, then append cases with edit. A response that hits the limit is truncated and does not count as a written file.`);
  }
  lines.push(`- After the first write, call run_tests before more than ${config.maxStepsWithoutRun} further reads or edits. The extension blocks the extra calls. Reading your own test file or rewriting a test file you created in this run with write (if edit fails to match) is allowed; pre-existing test files remain edit-only.`);
  lines.push("- Run tests only with run_tests. A filtered run does not verify the file.");
  lines.push("- If the source looks buggy or quirky, do not encode the bug as the expected value. Skip that case (it.skip, test.skip, or pytest.mark.skip) and add a BUG? comment so a human can review it.");
  lines.push("- Cover every entry of an enum, lookup table, switch, or named variant with at least one assertion. Example: a gate type must assert AND, OR, XOR, XNOR, NAND, and NOR, not only one of them.");
  if (config.appendSystem.trim()) {
    lines.push("", config.appendSystem.trim());
  }
  return lines.join("\n");
}

export function buildUserPrompt(kind: TaskKind, arg: string): string {
  const target = arg.trim();
  switch (kind) {
    case "test":
      return `Write unit tests for ${target}. Use find_testable, read the source once, write a short test skeleton, run_tests, then append cases with edit until RESULT: PASS. Include invalid inputs and boundaries. Do not copy expected strings from the implementation.`;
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
