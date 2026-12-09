import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { checkRead, checkWrite, relToCwd, staysInside } from "../src/guard.ts";
import type { GuardPolicy } from "../src/types.ts";

const policy: GuardPolicy = {
  allowedWriteGlobs: ["**/*.test.ts", "**/*.test.tsx", "**/test_*.py"],
  extraDenyGlobs: ["**/generated/**"],
  requireTestLikeName: true,
  allowOverwrite: false,
};

const cwd = "/repo";

test("guard allows new test files and edits", () => {
  assert.equal(checkWrite(cwd, "write", "lib/foo.test.ts", false, policy).ok, true);
  assert.equal(checkWrite(cwd, "edit", "lib/foo.test.ts", true, policy).ok, true);
  assert.equal(checkWrite(cwd, "write", "app/(home)/x/Foo.test.tsx", false, policy).ok, true);
  assert.equal(checkWrite(cwd, "write", "@lib/foo.test.ts", false, policy).ok, true);
  assert.equal(checkWrite(cwd, "write", "/repo/lib/foo.test.ts", false, policy).ok, true);
  assert.equal(checkWrite(cwd, "write", "pkg/test_codec.py", false, policy).ok, true);
});

test("guard blocks source, config, lockfiles, and non-test names", () => {
  for (const file of ["lib/foo.ts", "lib/foo.tsx", "package.json", "pnpm-lock.yaml", "vitest.config.ts", "lib/foo.test.js", "lib/foo.spec.ts", ".git/config"]) {
    assert.equal(checkWrite(cwd, "edit", file, true, policy).ok, false, file);
  }
});

test("guard blocks traversal, secrets, and extra deny globs", () => {
  for (const file of ["../x.test.ts", "/etc/foo.test.ts", "node_modules/pkg/a.test.ts", ".git/hooks/a.test.ts", "lib/generated/a.test.ts"]) {
    assert.equal(checkWrite(cwd, "write", file, false, policy).ok, false, file);
  }
});

test("guard refuses to overwrite an existing test unless allowed", () => {
  assert.equal(checkWrite(cwd, "write", "lib/foo.test.ts", true, policy).ok, false);
  assert.equal(checkWrite(cwd, "write", "lib/foo.test.ts", true, { ...policy, allowOverwrite: true }).ok, true);
});

test("guard blocks reading secrets and allows source", () => {
  assert.equal(checkRead(cwd, ".env").ok, false);
  assert.equal(checkRead(cwd, ".env.local").ok, false);
  assert.equal(checkRead(cwd, ".env.example").ok, true);
  assert.equal(checkRead(cwd, "/Users/x/.secrets/unsloth/api_key").ok, false);
  assert.equal(checkRead(cwd, "lib/foo.ts").ok, true);
  assert.equal(checkRead(cwd, ".git/config").ok, false);
});

test("relToCwd normalizes and rejects outside paths", () => {
  assert.equal(relToCwd(cwd, "/repo/lib/a.ts"), "lib/a.ts");
  assert.equal(relToCwd(cwd, "./lib/../lib/a.ts"), "lib/a.ts");
  assert.equal(relToCwd(cwd, "/other/a.ts"), null);
  assert.equal(relToCwd(cwd, ""), null);
});

test("staysInside rejects a symlink that leaves the project", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-guard-"));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "pi-guard-out-"));
  fs.mkdirSync(path.join(root, "lib"), { recursive: true });
  fs.symlinkSync(outside, path.join(root, "lib", "escape"));
  const escaped = staysInside(root, "lib/escape/foo.test.ts");
  assert.equal(escaped.ok, false);
  assert.match(escaped.reason ?? "", /symlink/);
  assert.equal(staysInside(root, "lib/foo.test.ts").ok, true);
});
