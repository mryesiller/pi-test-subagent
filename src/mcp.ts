import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import * as z from "zod";
import { loadConfig } from "./config.js";
import { launch } from "./launch.js";
import type { Profile } from "./types.js";

export const WRITE_UNIT_TESTS_TOOL = "write_unit_tests";

export const writeUnitTestsInput = z.object({
  target: z.string().describe("Source file, directory, or module to cover. Use an empty string with mode=next to pick an untested file."),
  projectRoot: z.string().optional().describe("Absolute or relative project root. Defaults to the process working directory."),
  framework: z.enum(["auto", "vitest", "jest", "node:test", "pytest"]).optional().describe("Test framework override. Default is auto-detect, then the project profile."),
  model: z.string().optional().describe("Model override as provider/model-id, for example anthropic/claude-sonnet-4-5 or local/qwen."),
  mode: z.enum(["test", "fix", "gaps", "next"]).optional().describe("test writes tests for target; fix repairs a test file; gaps fills missing exports; next picks an untested file."),
  maxRetries: z.number().int().min(1).max(20).optional().describe("Full test-run budget per file."),
});

export type WriteUnitTestsInput = z.infer<typeof writeUnitTestsInput>;

export function createMcpServer(): McpServer {
  const server = new McpServer({ name: "pi-test-subagent", version: "0.1.0" });
  server.registerTool(
    WRITE_UNIT_TESTS_TOOL,
    {
      title: "Write unit tests",
      description:
        "Write or fix unit tests with the pi-test-subagent. It only creates or edits test files, runs them, and returns a report: files touched, pass/fail counts, skipped targets, and blocked rule violations.",
      inputSchema: writeUnitTestsInput,
    },
    async (args) => {
      try {
        const text = await runWriteUnitTests(args);
        return { content: [{ type: "text" as const, text }] };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return { content: [{ type: "text" as const, text: message }], isError: true };
      }
    },
  );
  return server;
}

export async function runWriteUnitTests(args: WriteUnitTestsInput): Promise<string> {
  const projectRoot = args.projectRoot ? args.projectRoot : process.cwd();
  const cli: Profile = {};
  if (args.framework) cli.framework = args.framework;
  if (args.maxRetries) cli.retryBudget = args.maxRetries;
  if (args.model) {
    const slash = args.model.indexOf("/");
    if (slash <= 0) throw new Error("model must be provider/model-id");
    cli.model = { provider: args.model.slice(0, slash), id: args.model.slice(slash + 1) };
  }
  const config = loadConfig({ projectRoot, cli, cliReplacesModel: Boolean(args.model) });
  config.requireEdits = true;
  const kind = args.mode ?? "test";
  const result = await launch(config, { kind, arg: args.target, print: true, timeoutMs: config.runTimeoutMs, idleTimeoutMs: config.idleTimeoutMs });
  const body = result.report ? `${result.human}\n\n${JSON.stringify(result.report, null, 2)}` : result.human;
  if (result.modelText) return `${body}\n\nmodel:\n${result.modelText}`;
  return body;
}

export async function startMcpServer(transport?: Transport): Promise<McpServer> {
  const server = createMcpServer();
  await server.connect(transport ?? new StdioServerTransport());
  return server;
}

