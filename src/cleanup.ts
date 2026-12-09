import fs from "node:fs";
import path from "node:path";
import type { AgentReport, CleanupMode } from "./types.js";

const MARKER = "UNVERIFIED: pi-test-subagent stopped before this file passed run_tests.";

/**
 * Unverified files are those edited in this run and never followed by a passing full `run_tests`.
 * `mark` (default) leaves the file and inserts a banner. `delete` removes files this run created
 * and marks files that already existed. `leave` does not touch the tree; the report still lists them.
 */
export function applyUnverifiedCleanup(cwd: string, report: AgentReport, mode: CleanupMode): AgentReport {
  const marked: string[] = [];
  const deleted: string[] = [];
  if (mode !== "leave") {
    for (const file of report.files) {
      if (file.result !== "not_run") continue;
      const abs = path.resolve(cwd, file.path);
      const rel = path.relative(cwd, abs);
      if (rel.startsWith("..") || path.isAbsolute(rel) || !fs.existsSync(abs) || !fs.statSync(abs).isFile()) continue;
      if (mode === "delete" && file.action === "created") {
        fs.rmSync(abs, { force: true });
        deleted.push(file.path);
        continue;
      }
      const source = fs.readFileSync(abs, "utf8");
      const next = insertBanner(source, file.path);
      if (next !== source) {
        fs.writeFileSync(abs, next);
        marked.push(file.path);
      }
    }
  }
  return { ...report, cleanup: { mode, marked, deleted } };
}

export function insertBanner(source: string, filePath: string): string {
  if (source.includes(MARKER)) return source;
  const banner = filePath.endsWith(".py") ? `# ${MARKER}` : `// ${MARKER}`;
  const lines = source.split("\n");
  const first = lines[0] ?? "";
  if (/^\/\/\s*@vitest-environment\b/.test(first) || /^#!/.test(first)) {
    lines.splice(1, 0, banner);
    return lines.join("\n");
  }
  return `${banner}\n${source}`;
}
