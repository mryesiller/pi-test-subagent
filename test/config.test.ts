import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { ConfigError, detectFramework, loadConfig, validateProfile } from "../src/config.ts";

function tempProject(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "pi-cfg-"));
}

function withoutEnv(fn: () => void): void {
  const keys = ["PI_TEST_SUBAGENT_MODEL", "PI_TEST_SUBAGENT_BASE_URL", "PI_TEST_SUBAGENT_FRAMEWORK", "PI_TEST_SUBAGENT_HOME"];
  const saved = new Map(keys.map((key) => [key, process.env[key]]));
  for (const key of keys) delete process.env[key];
  try {
    fn();
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test("rejects raw API keys and unknown keys", () => {
  assert.throws(() => validateProfile({ model: { apiKey: "sk-ant-" + "a".repeat(20) } }), ConfigError);
  assert.throws(() => validateProfile({ notAField: true }), ConfigError);
  assert.equal(validateProfile({ model: { apiKeyEnv: "LOCAL_LLM_API_KEY", provider: "local", id: "qwen" } }).model?.apiKeyEnv, "LOCAL_LLM_API_KEY");
  assert.equal(validateProfile({ runner: "pnpm exec vitest", testCommand: "ignored" }).runner, "pnpm exec vitest");
});

test("precedence is defaults < user < project < --config < cli", () => {
  withoutEnv(() => {
    const root = tempProject();
    const home = tempProject();
    fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ devDependencies: { vitest: "1.0.0" } }));
    fs.mkdirSync(path.join(home, ".pi-test-subagent", "skills"), { recursive: true });
    fs.writeFileSync(
      path.join(home, ".pi-test-subagent", "config.json"),
      JSON.stringify({ retryBudget: 2, framework: "jest", thinking: "low" }),
    );
    fs.writeFileSync(path.join(home, ".pi-test-subagent", "APPEND_SYSTEM.md"), "user append");
    const projectDir = path.join(root, ".pi-test-subagent");
    fs.mkdirSync(projectDir, { recursive: true });
    fs.writeFileSync(path.join(projectDir, "config.json"), JSON.stringify({ retryBudget: 6, expectations: { minTests: 8 } }));
    fs.writeFileSync(path.join(projectDir, "APPEND_SYSTEM.md"), "project append");
    const extra = path.join(tempProject(), "extra.json");
    fs.writeFileSync(extra, JSON.stringify({ framework: "pytest", expectations: { maxTests: 30 } }));
    const config = loadConfig({
      projectRoot: root,
      homeDir: home,
      configFile: extra,
      cli: { retryBudget: 9 },
    });
    assert.equal(config.framework, "pytest");
    assert.equal(config.retryBudget, 9);
    assert.equal(config.expectations.minTests, 8);
    assert.equal(config.expectations.maxTests, 30);
    assert.equal(config.thinking, "low");
    assert.ok(config.layers.includes("user"));
    assert.ok(config.layers.includes("project"));
    assert.match(config.appendSystem, /user append/);
    assert.match(config.appendSystem, /project append/);
    assert.ok(config.skillDirs.some((dir) => dir.includes("skills")));
  });
});

test("cli --model drops an inherited local baseUrl", () => {
  withoutEnv(() => {
    const root = tempProject();
    fs.mkdirSync(path.join(root, ".pi-test-subagent"), { recursive: true });
    fs.writeFileSync(
      path.join(root, ".pi-test-subagent", "config.json"),
      JSON.stringify({ model: { provider: "local", id: "qwen", baseUrl: "http://127.0.0.1:9/v1", apiKey: "local" } }),
    );
    const config = loadConfig({
      projectRoot: root,
      includeUser: false,
      cli: { model: { provider: "anthropic", id: "claude" } },
      cliReplacesModel: true,
    });
    assert.equal(config.model?.provider, "anthropic");
    assert.equal(config.model?.id, "claude");
    assert.equal(config.model?.baseUrl, undefined);
  });
});

test("a configured model defaults to a 32768 output limit", () => {
  withoutEnv(() => {
    const root = tempProject();
    const config = loadConfig({
      projectRoot: root,
      includeUser: false,
      cli: { model: { provider: "local", id: "qwen", baseUrl: "http://127.0.0.1:9/v1", apiKey: "local" } },
    });
    assert.equal(config.model?.maxTokens, 32768);
    assert.equal(config.maxStepsWithoutRun, 6);
    assert.equal(config.cleanupUnverified, "mark");
    assert.equal(config.runTimeoutMs, 600_000);
    assert.equal(config.idleTimeoutMs, 180_000);
    assert.throws(() => validateProfile({ cleanupUnverified: "wipe" }), ConfigError);
  });
});

test("detects vitest, jest, and pytest", () => {
  const root = tempProject();
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ devDependencies: { vitest: "3.0.0" } }));
  assert.equal(detectFramework(root), "vitest");
  const jestRoot = tempProject();
  fs.writeFileSync(path.join(jestRoot, "jest.config.js"), "module.exports = {};\n");
  assert.equal(detectFramework(jestRoot), "jest");
  const py = tempProject();
  fs.writeFileSync(path.join(py, "pytest.ini"), "[pytest]\n");
  assert.equal(detectFramework(py), "pytest");
});
