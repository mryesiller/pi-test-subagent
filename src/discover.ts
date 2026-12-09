import fs from "node:fs";
import path from "node:path";
import { testPathFor } from "./naming.js";

export interface ExportInfo {
  name: string;
  kind: string;
  signature: string;
}

const SRC_RE = /\.(ts|tsx|js|jsx|mjs|cjs|py)$/;
const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", "coverage", ".next", ".venv", "venv", "__pycache__", ".pi", ".pi-test-subagent"]);

export function isTestFileName(file: string): boolean {
  return /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(file) || /(?:^|\/)test_[^/]+\.py$/.test(file) || /_test\.py$/.test(file);
}

export function scanExports(source: string): ExportInfo[] {
  const out: ExportInfo[] = [];
  const lines = source.split("\n");
  const seen = new Set<string>();
  const add = (name: string, kind: string, signature: string) => {
    if (!name || seen.has(name)) return;
    seen.add(name);
    out.push({ name, kind, signature: signature.replace(/\s+/g, " ").trim().slice(0, 150) });
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    let match = line.match(/^export\s+(?:async\s+)?function\s*\*?\s*([A-Za-z0-9_$]+)/);
    if (match?.[1]) {
      add(match[1], "function", joinSignature(lines, i));
      continue;
    }
    match = line.match(/^export\s+(?:const|let)\s+([A-Za-z0-9_$]+)/);
    if (match?.[1]) {
      add(match[1], /=>|function\s*\(/.test(line) ? "function" : "const", line);
      continue;
    }
    match = line.match(/^export\s+(?:abstract\s+)?class\s+([A-Za-z0-9_$]+)/);
    if (match?.[1]) {
      add(match[1], "class", line);
      continue;
    }
    match = line.match(/^export\s+(?:const\s+)?enum\s+([A-Za-z0-9_$]+)/);
    if (match?.[1]) {
      add(match[1], "enum", line);
      continue;
    }
    match = line.match(/^export\s+default\s+(?:async\s+)?(?:function\s*\*?\s*([A-Za-z0-9_$]+)?|class\s+([A-Za-z0-9_$]+)?)?/);
    if (match && /^export\s+default\b/.test(line)) {
      add(match[1] ?? match[2] ?? "default", "default", line);
      continue;
    }
    match = line.match(/^export\s+\{([^}]*)\}(?:\s+from\s+["'](.+)["'])?/);
    if (match && !/^export\s+type\b/.test(line)) {
      for (const part of (match[1] ?? "").split(",")) {
        const name = part.trim().replace(/^type\s+.*/, "").split(/\s+as\s+/).pop()?.trim();
        if (name) add(name, "re-export", match[2] ? `from ${match[2]}` : "");
      }
      continue;
    }
    match = line.match(/^(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/);
    if (match?.[1] && !match[1].startsWith("_")) add(match[1], "function", line);
    match = line.match(/^(?:export\s+)?(?:async\s+)?function\s+([A-Za-z0-9_$]+)/);
    if (match?.[1] && !line.startsWith("export ") && !match[1].startsWith("_")) add(match[1], "function", line);
  }
  return out;
}

function joinSignature(lines: string[], index: number): string {
  let text = lines[index] ?? "";
  for (let k = 1; k <= 3 && !/[{]\s*$|=>|=\s*$/.test(text) && index + k < lines.length; k++) {
    text += ` ${lines[index + k]?.trim() ?? ""}`;
  }
  return text;
}

export function hints(source: string, framework: string): string[] {
  const found: string[] = [];
  if (/^["']use client["']/m.test(source.slice(0, 200))) found.push("client component");
  if (/\b(window|document|navigator|localStorage|sessionStorage|matchMedia)\b/.test(source)) found.push("uses browser APIs; stub them");
  if (/Math\.random|Date\.now\(\)|new Date\(\)|randomUUID/.test(source)) found.push("non-deterministic (time/random): fake timers or fixed input");
  if (/\bfetch\s*\(|XMLHttpRequest/.test(source)) found.push("network: mock fetch, do not call the network");
  if (framework === "vitest" && /from\s+["']vitest["']|vi\./.test(source)) found.push("vitest mocks");
  return found;
}

export interface DiscoverOptions {
  cwd: string;
  sourceRoots: string[];
  namingPattern: string;
  framework: string;
}

export function describeTarget(opts: DiscoverOptions, target: string): { text: string; skipped?: { target: string; reason: string } } {
  const files = resolveTargets(opts.cwd, opts.sourceRoots, target);
  if (files.length === 0) {
    return {
      text: `No source found for "${target}". Pass a file path or directory under ${opts.sourceRoots.join(", ") || "."}.`,
      skipped: { target, reason: "no source file matched" },
    };
  }
  const out: string[] = [];
  for (const file of files.slice(0, 12)) {
    const rel = path.relative(opts.cwd, file).split(path.sep).join("/");
    const src = readSafe(file);
    const exports = scanExports(src);
    const tests = siblingTests(file);
    const testText = tests.map(readSafe).join("\n");
    const suggested = testPathFor(rel, opts.namingPattern);
    out.push(`## ${rel} (${src.split("\n").length} lines)`);
    out.push(tests.length ? `existing tests: ${tests.map((f) => relOf(opts.cwd, f)).join(", ")} -> use edit` : `existing tests: none -> create ${suggested} with write`);
    const notes = hints(src, opts.framework);
    if (notes.length) out.push(`hints: ${notes.join("; ")}`);
    if (exports.length === 0) out.push("exports: none found");
    for (const item of exports.slice(0, 40)) {
      const mark = tests.length === 0 ? "·" : new RegExp(`\\b${item.name.replace(/\$/g, "\\$")}\\b`).test(testText) ? "✓" : "✗";
      out.push(`  ${mark} ${item.kind} ${item.name}${item.signature ? ` — ${item.signature}` : ""}`);
    }
  }
  if (files.length > 12) out.push(`… ${files.length - 12} more files; pass a specific file.`);
  out.push("legend: ✓ name appears in an existing test, ✗ not mentioned, · no test file");
  return { text: out.join("\n") };
}

export function listUntested(opts: DiscoverOptions, limit: number, prefix?: string): string {
  const rows: { rel: string; exports: number; lines: number }[] = [];
  for (const root of opts.sourceRoots) {
    walk(path.join(opts.cwd, root), 0, (file) => {
      if (isTestFileName(file) || file.endsWith(".d.ts")) return;
      if (siblingTests(file).length > 0) return;
      const base = path.basename(file);
      if (/^(index|types?|constants?)\.[a-z]+$/.test(base)) return;
      const rel = path.relative(opts.cwd, file).split(path.sep).join("/");
      if (prefix && !rel.includes(prefix)) return;
      const src = readSafe(file);
      const count = scanExports(src).length;
      if (count === 0) return;
      rows.push({ rel, exports: count, lines: src.split("\n").length });
    });
  }
  rows.sort((a, b) => b.exports - a.exports || a.lines - b.lines);
  const shown = rows.slice(0, limit);
  const lines = shown.map((row) => `${row.rel}  (${row.exports} exports, ${row.lines} lines)`);
  return `${rows.length} source files with exports and no sibling test:\n${lines.join("\n")}`;
}

function walk(dir: string, depth: number, onFile: (file: string) => void): void {
  if (depth > 4) return;
  let entries: fs.Dirent[] = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name) || entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, depth + 1, onFile);
    else if (entry.isFile() && SRC_RE.test(entry.name)) onFile(full);
  }
}

export function resolveTargets(cwd: string, sourceRoots: string[], target: string): string[] {
  const cleaned = target.trim().replace(/^@/, "").replace(/\/$/, "");
  if (!cleaned) return [];
  const abs = path.resolve(cwd, cleaned);
  if (!isInside(cwd, abs)) return [];
  if (fs.existsSync(abs) && fs.statSync(abs).isFile()) return isTestFileName(abs) ? [] : [abs];
  if (fs.existsSync(abs) && fs.statSync(abs).isDirectory()) return listSrc(abs);
  const found: string[] = [];
  for (const root of sourceRoots) {
    for (const ext of [".ts", ".tsx", ".js", ".jsx", ".mjs", ".py"]) {
      const file = path.join(cwd, root, cleaned + ext);
      if (fs.existsSync(file)) found.push(file);
    }
    const dir = path.join(cwd, root, cleaned);
    if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) found.push(...listSrc(dir));
  }
  return [...new Set(found)];
}

function listSrc(dir: string): string[] {
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && SRC_RE.test(entry.name) && !isTestFileName(entry.name) && !entry.name.endsWith(".d.ts"))
      .map((entry) => path.join(dir, entry.name))
      .sort();
  } catch {
    return [];
  }
}

function siblingTests(file: string): string[] {
  const dir = path.dirname(file);
  const stem = path.basename(file).replace(/\.(ts|tsx|js|jsx|mjs|cjs|py)$/, "");
  try {
    return fs
      .readdirSync(dir)
      .filter((name) => isTestFileName(name) && (name.startsWith(`${stem}.`) || name.startsWith(`test_${stem}.`) || name.startsWith(`${stem}_test.`)))
      .map((name) => path.join(dir, name));
  } catch {
    return [];
  }
}

function readSafe(file: string): string {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

function relOf(cwd: string, file: string): string {
  return path.relative(cwd, file).split(path.sep).join("/");
}

function isInside(cwd: string, abs: string): boolean {
  const rel = path.relative(cwd, abs);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}
