# pi-test-subagent

A [pi](https://www.npmjs.com/package/@earendil-works/pi-coding-agent) coding agent (`@earendil-works/pi-coding-agent` 1.1.0) that only writes unit tests. The same package is a CLI and an MCP server. Rules that matter (where it may write, that it must actually run the tests, retry budget, the final report) are enforced in code, so a small local model and a hosted model follow the same guardrails.

## Install

```bash
npm install -g pi-test-subagent
# or, from a checkout:
npm install && npm run build
node dist/cli.js --help
```

Requires Node.js 20+. The `pi` CLI is installed with this package; you do not install it separately.

## Direct use

Run it inside the repo you want tests for:

```bash
pi-test-subagent src/palindrome.ts
pi-test-subagent file lib/hash.ts
pi-test-subagent fix src/palindrome.test.ts
pi-test-subagent gaps lib/codec.ts
pi-test-subagent next
pi-test-subagent --print --json src/palindrome.ts
```

`--print` / `-p` runs once and prints the report. Without it, a terminal session is interactive. Non-interactive stdout (including MCP) always uses print mode.

Useful flags: `--root`, `--model provider/id`, `--framework vitest|jest|node:test|pytest|auto`, `--runner "pnpm exec vitest"`, `--config file.json`, `--retry-budget`, `--min-tests`, `--max-tests`, `--cleanup mark|delete|leave`, `--timeout-ms`, `--idle-timeout-ms`, `--dry-run`.

Exit codes: `0` the report is ok, `1` the report is not ok, `2` bad config or usage, `3` the wall-clock or idle limit killed the run. A timeout does not exit `143`.

## MCP

The stdio server exposes one tool, `write_unit_tests`:

| Argument | Required | Meaning |
|---|---|---|
| `target` | yes | Source file, directory, or module. Empty with `mode: "next"` picks an untested file. |
| `projectRoot` | no | Defaults to the server's working directory. |
| `framework` | no | `auto`, `vitest`, `jest`, `node:test`, `pytest`. |
| `model` | no | `provider/model-id` override. |
| `mode` | no | `test` (default), `fix`, `gaps`, `next`. |
| `maxRetries` | no | Full test runs per file. |

The tool result is a human summary plus a JSON report: files touched, pass/fail/skipped counts, skipped targets, and rule violations the guard blocked.

### Cursor

`.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "pi-test-subagent": {
      "command": "pi-test-subagent",
      "args": ["mcp"]
    }
  }
}
```

### Claude Code

```bash
claude mcp add pi-test-subagent -- pi-test-subagent mcp
```

### opencode

`opencode.json`:

```json
{
  "mcp": {
    "pi-test-subagent": {
      "type": "local",
      "command": ["pi-test-subagent", "mcp"]
    }
  }
}
```

pi itself can launch the same server (`pi mcp add`), but this agent starts pi with `--no-mcp` so the test-writer does not recursively call itself.

## Models

Pass `--model provider/id` or set `model` in a profile. Built-in pi providers (Anthropic, OpenAI, OpenRouter, and the others in pi's provider list) use that provider's environment variable, for example `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, or `OPENROUTER_API_KEY`. Nothing in this repo stores a key.

```bash
export ANTHROPIC_API_KEY=...
pi-test-subagent --model anthropic/claude-sonnet-4-5 src/palindrome.ts
```

A local OpenAI-compatible server (Unsloth, LM Studio, llama.cpp, vLLM) is a `model` block with `baseUrl`. The server is often another machine on the LAN, not localhost. The key is an env var, a `$ENV` reference, or a short dummy such as `"local"` when the server does not check it. When `maxTokens` is omitted, a configured model gets an output limit of 32768:

```json
{
  "model": {
    "provider": "local",
    "id": "unsloth/Qwen4-35B-A3B-GGUF",
    "baseUrl": "http://LAN_HOST:8888/v1",
    "api": "openai-completions",
    "apiKeyEnv": "LOCAL_LLM_API_KEY",
    "contextWindow": 131072,
    "maxTokens": 32768,
    "compat": { "supportsDeveloperRole": false, "supportsReasoningEffort": false }
  }
}
```

Replace `LAN_HOST` before running. One such server is `http://192.168.1.195:8888/v1` with model id `unsloth/Qwen4-35B-A3B-GGUF`.

`PI_TEST_SUBAGENT_MODEL=provider/id` and `PI_TEST_SUBAGENT_BASE_URL` override the profile. A raw key in JSON is rejected if it looks like a real secret.

See `examples/devtools-local-model/` for the Next.js profile (Vitest, tests beside `lib/*.ts`, the same local Qwen). `baseUrl` there is the `LAN_HOST` placeholder.

## Project profile

```bash
pi-test-subagent init
```

writes `<repo>/.pi-test-subagent/config.json` and `APPEND_SYSTEM.md`. You can also add `skills/` and `prompts/` next to the config. The same files under `~/.pi-test-subagent/` (or `$PI_TEST_SUBAGENT_HOME`) apply to every repo.

**Precedence** (later wins for scalars and for arrays such as globs; skill directories and `APPEND_SYSTEM.md` accumulate):

1. Built-in defaults
2. User-global `~/.pi-test-subagent/`
3. Project `<root>/.pi-test-subagent/`
4. `--config <file>` (and `APPEND_SYSTEM.md` / `skills/` / `prompts/` beside that file)
5. Environment (`PI_TEST_SUBAGENT_MODEL`, `PI_TEST_SUBAGENT_BASE_URL`, `PI_TEST_SUBAGENT_FRAMEWORK`) and CLI flags

`--model` selects a provider id and drops an inherited `baseUrl`, so a cloud model is not sent to a local endpoint by accident.

What a profile can change: framework and `runner`, test-file pattern (`{dir}`, `{name}`, `{ext}`), `sourceRoots`, `allowedWriteGlobs`, `extraDenyGlobs`, `expectations.minTests` / `maxTests`, `retryBudget`, `thinking`, and the model. It cannot turn off the hard deny list (git, lockfiles, `package.json`, env files, secrets, framework config, `node_modules`, `.pi-test-subagent/` itself).

Run control:

| Key | Default | Meaning |
|---|---|---|
| `retryBudget` | 4 | Full `run_tests` calls per file, including the first. The next call is refused and not counted. |
| `runTimeoutMs` | 600000 | Wall-clock limit for one agent run. `--timeout-ms` overrides it. Exit code `3`. |
| `idleTimeoutMs` | `max(180000, testTimeoutMs + 60000)` | In print/MCP mode, kill the run after this long with no tokens and no tool activity. `0` disables it. Should be longer than `testTimeoutMs`. Exit code `3`. |
| `maxStepsWithoutRun` | 6 | After the first test write, further reads and edits are blocked until `run_tests`. |
| `cleanupUnverified` | `mark` | Files never verified by a later full `run_tests`. `mark` inserts an `UNVERIFIED` banner (default). `delete` removes files this run created and marks files that already existed. `leave` only lists them in the report. |
| `model.maxTokens` | 32768 when a model is set | Output token limit written into pi's `models.json` for a custom endpoint. |

`maxTests` is a hard failure: a green file with more executed tests than the limit is not ok, and the agent is told to delete cases before it can finish. Write a short skeleton, call `run_tests`, then append with `edit`, so one response does not have to hold the whole file.

Framework detection looks at dependencies and config files: Vitest, then Jest, then pytest, then `node --test` / a `package.json`. Override with `framework`.

## Rules

- Only test files can be created or edited. The default allow-list is `*.test.*`, `*.spec.*`, `test_*.py`, and `*_test.py`, and the basename must look like a test unless `requireTestLikeName` is false. `write` will not overwrite an existing test; use `edit`.
- Shell tools are not enabled. `bash` / `powershell` calls are blocked, including `node --check` as a fake success.
- The run cannot finish until every file it changed has a later full `run_tests` that printed `RESULT: PASS`, or the run cap / nudge cap is exhausted. `retryBudget` is that cap and includes the first full call. A name filter does not count. After every edited file is already green, another `run_tests` returns `RESULT: DONE` and does not run the suite; the second one stops the agent with `finished: "done"`. After the first write, more than `maxStepsWithoutRun` reads or edits are blocked until that run.
- A runner that exits non-zero is a failure even when every assertion passed (unhandled rejection, leftover timer, "Errors 1 error").
- `.only`, snapshots, `expect(fn(x)).toBe(fn(x))`, and tests with no assertion fail the run even if the runner is green.
- Expected values are supposed to come from a spec, a hand calculation, or a known vector, including invalid inputs and boundaries. Cover every enum value, lookup-table key, switch arm, and named variant (every gate AND/OR/XOR/XNOR/NAND/NOR, not just one). If the source looks buggy, skip that case with a `BUG?` comment instead of encoding the bug as the expected value. The process can block the tautology above; it cannot prove every literal was derived independently.
- The machine-readable report (also printed with `--json`) lists files (`created` or `edited`), counts, skipped targets, blocked violations, and whether the test-count expectation was met. `expectations.met` is false when no test file was created or edited, and when a file is under `minTests`. `runBudget.callsPerFile` is the enforced cap (including the first call). `runBudget.maxCallsOnFile` is the most any file used. `runBudget.retriesAfterFirst` is `maxCallsOnFile - 1`. `reliability.testRuns` is the sum of full calls. `reliability.failedAttempts` is how many of those calls failed. A killed or report-less process still writes `finished: "timeout"` and exits `3`. A run that writes nothing includes the cause, such as `stopReason: length` when the output token limit truncated the response.

## Türkçe hızlı başlangıç

```bash
npm install -g pi-test-subagent
cd proje
pi-test-subagent init
pi-test-subagent src/modul.ts
```

Ajan yalnızca test dosyası yazar, testi gerçekten çalıştırır ve yeşil olmayan koşuyu bitmiş saymaz. `maxTests` aşılırsa sonuç başarısızdır. Dosyayı tek cevapta yazmak yerine kısa bir iskelet yazın, `run_tests` çağırın, sonra `edit` ile ekleyin. Model için `--model anthropic/...` veya profildeki `model.baseUrl` kullanılır; yerel sunucu çoğu zaman başka bir LAN makinesindedir (`http://LAN_HOST:8888/v1`). `maxTokens` varsayılanı 32768'dir. Anahtarları dosyaya yazmayın; `apiKeyEnv` kullanın. Zaman aşımı `finished: "timeout"` raporu yazar ve süreç `3` ile çıkar (`143` değil). Hiç test dosyası yazılmazsa `expectations.met` yanlıştır. `retryBudget` dosya başına ilk çağrı dahil tam `run_tests` sayısıdır. Enum, tablo, switch ve adlandırılmış her seçenek için en az bir assertion gerekir. `cleanupUnverified` (`mark` varsayılan, `delete`, `leave`) doğrulanmamış test dosyalarına ne olacağını seçer. Proje ayarı `.pi-test-subagent/config.json` içindedir ve komut satırı bayrakları onu ezer.

## Development

```bash
npm install
npm test
npm run typecheck
```

`npm test` builds `dist/` and runs the unit tests, adapter runs (Vitest, Jest, node:test, pytest when installed), the MCP schema, and a mock-model end-to-end run. `examples/sample-ts-vitest` is a separate Vitest project.

## Limitations

- Pinned to pi 1.1.0. Newer pi releases may change the extension API.
- Independent expected values are prompted and partially linted, not proved.
- Coverage percentages are not collected. Expectations are test counts.
- The devtools local-model profile is an example. CI does not call a live Qwen endpoint. Point `baseUrl` at the LAN host (the trial used `http://192.168.1.195:8888/v1`) before a real run.
- `cleanupUnverified: "delete"` removes only files this run created. An existing test file that was edited and never re-run is marked, not deleted.
- Custom `runner` commands are executed by this process, not by the model. Review them; they come from your profile.
