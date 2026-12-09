import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../src/config.ts";
import { launch } from "../src/launch.ts";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const vitestBin = path.join(repoRoot, "node_modules/vitest/vitest.mjs");

const testSource = `import { describe, expect, it } from "vitest";
import { clamp } from "./clamp.ts";

describe("clamp", () => {
  it("returns a value inside the range", () => {
    expect(clamp(5, 0, 10)).toBe(5);
  });
  it("clamps below the minimum", () => {
    expect(clamp(-1, 0, 10)).toBe(0);
  });
  it("clamps above the maximum", () => {
    expect(clamp(99, 0, 10)).toBe(10);
  });
  it("rejects a minimum greater than the maximum", () => {
    expect(() => clamp(1, 5, 0)).toThrow(RangeError);
  });
  it("rejects NaN", () => {
    expect(() => clamp(Number.NaN, 0, 1)).toThrow(TypeError);
  });
});
`;

function chunk(delta: Record<string, unknown>, finish: string | null): string {
  return JSON.stringify({
    id: "chatcmpl-mock",
    object: "chat.completion.chunk",
    created: 1,
    model: "mock",
    choices: [{ index: 0, delta, finish_reason: finish }],
  });
}

function toolChunks(name: string, args: unknown): string[] {
  const id = `call_${name}_${Math.random().toString(16).slice(2)}`;
  return [
    chunk({ role: "assistant", content: null, tool_calls: [{ index: 0, id, type: "function", function: { name, arguments: "" } }] }, null),
    chunk({ tool_calls: [{ index: 0, function: { arguments: JSON.stringify(args) } }] }, null),
    chunk({}, "tool_calls"),
  ];
}

function textChunks(text: string): string[] {
  return [chunk({ role: "assistant", content: text }, null), chunk({}, "stop")];
}

function startMock(): Promise<{ url: string; close: () => Promise<void>; requests: unknown[] }> {
  const requests: unknown[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
      requests.push({ url: req.url, body });
      const messages = Array.isArray(body.messages) ? body.messages : [];
      const step = messages.filter((message: { role?: string }) => message.role === "tool").length;
      let events: string[];
      if (step === 0) events = toolChunks("find_testable", { target: "src/clamp.ts" });
      else if (step === 1) events = toolChunks("read", { path: "src/clamp.ts" });
      else if (step === 2) events = toolChunks("write", { path: "src/clamp.test.ts", content: testSource });
      else if (step === 3) events = toolChunks("run_tests", { file: "src/clamp.test.ts" });
      else events = textChunks("TESTS: src/clamp.test.ts passed 5, failed 0. BUG?: none.");
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
      for (const event of events) res.write(`data: ${event}\n\n`);
      res.write("data: [DONE]\n\n");
      res.end();
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      resolve({
        url: `http://127.0.0.1:${port}/v1`,
        requests,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

test("mock OpenAI endpoint drives pi to write and run a vitest file", { timeout: 180_000 }, async () => {
  const mock = await startMock();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-mock-"));
  fs.mkdirSync(path.join(root, "src"));
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ type: "module" }));
  fs.writeFileSync(
    path.join(root, "src", "clamp.ts"),
    `export function clamp(n: number, min: number, max: number): number {
  if (Number.isNaN(n) || Number.isNaN(min) || Number.isNaN(max)) throw new TypeError("clamp expects numbers");
  if (min > max) throw new RangeError("min > max");
  return Math.min(max, Math.max(min, n));
}
`,
  );
  const profile = path.join(root, "profile.json");
  fs.writeFileSync(
    profile,
    JSON.stringify({
      framework: "vitest",
      runner: `${process.execPath} ${vitestBin}`,
      sourceRoots: ["src"],
      naming: { pattern: "{dir}/{name}.test.{ext}" },
      expectations: { minTests: 3 },
      model: {
        provider: "mock",
        id: "mock",
        baseUrl: mock.url,
        api: "openai-completions",
        apiKey: "local",
        contextWindow: 8192,
        maxTokens: 2048,
        reasoning: false,
        compat: { supportsDeveloperRole: false, supportsReasoningEffort: false },
      },
    }),
  );
  const saved = {
    model: process.env.PI_TEST_SUBAGENT_MODEL,
    base: process.env.PI_TEST_SUBAGENT_BASE_URL,
    framework: process.env.PI_TEST_SUBAGENT_FRAMEWORK,
  };
  delete process.env.PI_TEST_SUBAGENT_MODEL;
  delete process.env.PI_TEST_SUBAGENT_BASE_URL;
  delete process.env.PI_TEST_SUBAGENT_FRAMEWORK;
  try {
    const config = loadConfig({ projectRoot: root, includeUser: false, configFile: profile });
    config.requireEdits = true;
    const result = await launch(config, { kind: "test", arg: "src/clamp.ts", print: true, timeoutMs: 150_000 });
    if (!result.report?.ok) {
      const debug = {
        human: result.human,
        modelText: result.modelText.slice(0, 2000),
        requests: mock.requests.map((request) => {
          const body = (request as { body?: { messages?: unknown } }).body;
          return { url: (request as { url?: string }).url, messages: body?.messages };
        }),
      };
      fs.writeFileSync(path.join(root, "debug.json"), JSON.stringify(debug, null, 2));
    }
    assert.equal(result.report?.ok, true, `${result.human}\n${result.modelText.slice(0, 1500)}\ndebug: ${root}/debug.json`);
    assert.equal(fs.existsSync(path.join(root, "src", "clamp.test.ts")), true);
    assert.equal(result.report?.files[0]?.result, "pass");
    assert.ok((result.report?.totals.passed ?? 0) >= 3);
  } finally {
    for (const [key, value] of Object.entries({ PI_TEST_SUBAGENT_MODEL: saved.model, PI_TEST_SUBAGENT_BASE_URL: saved.base, PI_TEST_SUBAGENT_FRAMEWORK: saved.framework })) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await mock.close();
  }
});
