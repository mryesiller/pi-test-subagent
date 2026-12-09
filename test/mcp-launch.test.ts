import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { loadConfig } from "../src/config.ts";
import { launch, modelsJson } from "../src/launch.ts";
import { createMcpServer, writeUnitTestsInput } from "../src/mcp.ts";

test("MCP tool schema requires a target and describes the report", async () => {
  const server = createMcpServer();
  const client = new Client({ name: "test", version: "0.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  const listed = await client.listTools();
  const tool = listed.tools.find((item) => item.name === "write_unit_tests");
  assert.ok(tool);
  assert.match(tool.description ?? "", /pass\/fail/);
  const schema = tool.inputSchema as { required?: string[]; properties?: Record<string, { type?: string; enum?: string[] }> };
  assert.deepEqual(schema.required, ["target"]);
  assert.equal(schema.properties?.target?.type, "string");
  assert.ok(schema.properties?.framework?.enum?.includes("vitest"));
  assert.ok(schema.properties?.framework?.enum?.includes("jest"));
  assert.ok(schema.properties?.mode?.enum?.includes("fix"));
  assert.equal(writeUnitTestsInput.safeParse({ target: "src/a.ts" }).success, true);
  assert.equal(writeUnitTestsInput.safeParse({}).success, false);
  await client.close();
});

test("dry-run argv isolates pi from project skills, shell, and MCP", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-launch-"));
  const saved = process.env.PI_TEST_SUBAGENT_MODEL;
  delete process.env.PI_TEST_SUBAGENT_MODEL;
  delete process.env.PI_TEST_SUBAGENT_BASE_URL;
  delete process.env.PI_TEST_SUBAGENT_FRAMEWORK;
  try {
    const config = loadConfig({ projectRoot: root, includeUser: false, cli: { framework: "node:test" } });
    const result = await launch(config, { kind: "test", arg: "src/a.ts", print: true, timeoutMs: 1000, dryRun: true });
    const argv = result.argv.join(" ");
    assert.match(argv, /--no-approve/);
    assert.match(argv, /--no-mcp/);
    assert.match(argv, /--no-context-files/);
    assert.match(argv, /--no-extensions/);
    assert.match(argv, /run_tests,find_testable/);
    assert.doesNotMatch(argv, /,bash|bash,/);
    assert.match(argv, /src\/a\.ts/);
  } finally {
    if (saved === undefined) delete process.env.PI_TEST_SUBAGENT_MODEL;
    else process.env.PI_TEST_SUBAGENT_MODEL = saved;
  }
});

test("models.json keeps secrets as env references and skips built-in providers", () => {
  assert.deepEqual(modelsJson({ provider: "anthropic", id: "claude" }), { providers: {} });
  const local = modelsJson({
    provider: "local",
    id: "qwen",
    baseUrl: "http://127.0.0.1:8888/v1",
    api: "openai-completions",
    apiKeyEnv: "LOCAL_LLM_API_KEY",
    apiKeyRef: "$LOCAL_LLM_API_KEY",
    compat: { supportsDeveloperRole: false },
  });
  const provider = local.providers.local as { apiKey: string; baseUrl: string; models: { maxTokens: number }[] };
  assert.equal(provider.apiKey, "$LOCAL_LLM_API_KEY");
  assert.equal(provider.baseUrl, "http://127.0.0.1:8888/v1");
  assert.equal(provider.models[0]?.maxTokens, 32768);
});
