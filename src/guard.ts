import fs from "node:fs";
import path from "node:path";
import { matchAnyGlob } from "./glob.js";
import type { GuardPolicy, GuardResult } from "./types.js";

/** Non-overridable. A profile can add denials; it cannot remove these. */
export const HARD_DENY_GLOBS: readonly string[] = [
  "**/.git/**",
  "**/.git",
  "**/node_modules/**",
  "**/.venv/**",
  "**/venv/**",
  "**/__pycache__/**",
  "**/dist/**",
  "**/build/**",
  "**/coverage/**",
  "**/.next/**",
  "**/.vercel/**",
  "**/.pi/**",
  "**/.pi-test-subagent/**",
  "**/__snapshots__/**",
  "**/.secrets/**",
  "**/.ssh/**",
  "**/.aws/**",
  "**/.gnupg/**",
  "**/package.json",
  "**/package-lock.json",
  "**/pnpm-lock.yaml",
  "**/yarn.lock",
  "**/bun.lock",
  "**/bun.lockb",
  "**/npm-shrinkwrap.json",
  "**/poetry.lock",
  "**/Pipfile.lock",
  "**/uv.lock",
  "**/Cargo.lock",
  "**/Cargo.toml",
  "**/go.sum",
  "**/go.mod",
  "**/composer.lock",
  "**/Gemfile.lock",
  "**/.env",
  "**/.env.*",
  "**/.npmrc",
  "**/.nvmrc",
  "**/tsconfig.json",
  "**/tsconfig.*.json",
  "**/jsconfig.json",
  "**/vitest.config.*",
  "**/vite.config.*",
  "**/jest.config.*",
  "**/pytest.ini",
  "**/pyproject.toml",
  "**/setup.cfg",
  "**/setup.py",
  "**/requirements.txt",
  "**/Dockerfile",
  "**/docker-compose*.yml",
  "**/docker-compose*.yaml",
  "**/auth.json",
  "**/credentials.json",
];

const TEST_LIKE = [
  /\.(?:test|spec)\.[cm]?[jt]sx?$/,
  /\.(?:test|spec)\.py$/,
  /(?:^|\/)test_[^/]+\.py$/,
  /(?:^|\/)[^/]+_test\.py$/,
];

const SECRET_DIRS = new Set([".secrets", ".ssh", ".aws", ".gnupg"]);

export function normalizeInputPath(raw: unknown): string {
  let p = String(raw ?? "").trim();
  if (p.startsWith("@")) p = p.slice(1);
  if (p === "~" || p.startsWith("~/")) p = (process.env.HOME ?? "") + p.slice(1);
  return p;
}

/** Path relative to cwd with forward slashes, or null when it is cwd itself or outside it. Lexical only. */
export function relToCwd(cwd: string, raw: unknown): string | null {
  const abs = path.resolve(cwd, normalizeInputPath(raw));
  const rel = path.relative(cwd, abs);
  if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) return null;
  return rel.split(path.sep).join("/");
}

export function isTestLikeName(rel: string): boolean {
  return TEST_LIKE.some((re) => re.test(rel));
}

export function checkWrite(
  cwd: string,
  tool: "write" | "edit",
  raw: unknown,
  exists: boolean,
  policy: GuardPolicy,
): GuardResult {
  const rel = relToCwd(cwd, raw);
  if (rel === null) {
    return { ok: false, reason: `BLOCKED: ${String(raw)} is outside the project. Only test files inside the repo may be written.` };
  }
  if (matchAnyGlob(HARD_DENY_GLOBS, rel) || matchAnyGlob(policy.extraDenyGlobs, rel)) {
    return {
      ok: false,
      reason: `BLOCKED: ${rel} is protected (source config, lockfile, git, secrets, or a denied path). Test files only.`,
    };
  }
  if (policy.requireTestLikeName && !isTestLikeName(rel)) {
    return {
      ok: false,
      reason:
        `BLOCKED: ${rel} is not a test file. You may only create or edit test files ` +
        `(*.test.ts, *.spec.js, test_*.py, *_test.py). Source is read-only. ` +
        `If the source looks buggy, skip that test and add a comment \`BUG?: expected X, got Y\`.`,
    };
  }
  if (!matchAnyGlob(policy.allowedWriteGlobs, rel)) {
    return {
      ok: false,
      reason: `BLOCKED: ${rel} does not match the project's allowed test globs (${policy.allowedWriteGlobs.join(", ")}).`,
    };
  }
  if (tool === "write" && exists && !policy.allowOverwrite) {
    return {
      ok: false,
      reason: `BLOCKED: ${rel} already exists. Do not overwrite existing tests. Use edit to add cases.`,
    };
  }
  return { ok: true };
}

export function checkRead(cwd: string, raw: unknown): GuardResult {
  const abs = path.resolve(cwd, normalizeInputPath(raw));
  const base = path.basename(abs);
  const segments = abs.split(path.sep);
  if (/^\.env(\..*)?$/.test(base) && base !== ".env.example") {
    return { ok: false, reason: `BLOCKED: ${base} may contain secrets. Reading env files is not allowed.` };
  }
  if (segments.some((s) => SECRET_DIRS.has(s)) || base === "auth.json" || base === "credentials.json") {
    return { ok: false, reason: "BLOCKED: that path holds credentials. Not allowed." };
  }
  const rel = relToCwd(cwd, raw);
  if (rel && (rel === ".git" || rel.startsWith(".git/"))) {
    return { ok: false, reason: "BLOCKED: reading .git is not allowed." };
  }
  return { ok: true };
}

/**
 * Resolve `raw` and reject symlink escapes that leave `cwd`.
 * Missing files are checked via the nearest existing parent.
 */
export function staysInside(cwd: string, raw: unknown): GuardResult {
  const lexical = relToCwd(cwd, raw);
  if (lexical === null) {
    return { ok: false, reason: `BLOCKED: ${String(raw)} is outside the project.` };
  }
  const abs = path.resolve(cwd, normalizeInputPath(raw));
  let cursor = abs;
  const missing: string[] = [];
  while (!fs.existsSync(cursor)) {
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    missing.push(path.basename(cursor));
    cursor = parent;
  }
  let real: string;
  try {
    real = fs.realpathSync(cursor);
  } catch {
    return { ok: true };
  }
  const rebuilt = path.join(real, ...missing.reverse());
  const rel = path.relative(fs.realpathSync(cwd), rebuilt);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    return { ok: false, reason: `BLOCKED: ${lexical} resolves outside the project through a symlink.` };
  }
  return { ok: true };
}

export function policyFromConfig(config: GuardPolicy): GuardPolicy {
  return {
    allowedWriteGlobs: config.allowedWriteGlobs,
    extraDenyGlobs: config.extraDenyGlobs,
    requireTestLikeName: config.requireTestLikeName,
    allowOverwrite: config.allowOverwrite,
  };
}
