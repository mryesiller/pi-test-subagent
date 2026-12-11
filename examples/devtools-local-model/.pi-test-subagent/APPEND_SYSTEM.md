REPO FACTS (devtools.tools-style Next.js / TypeScript repo)
- Tool logic lives in `lib/<slug>.ts` or `lib/<slug>/*.ts`. UI is elsewhere; prefer `lib/` for the first tests.
- Tests sit next to the source: `lib/foo.ts` -> `lib/foo.test.ts`. Do not create a separate `__tests__` tree.
- Import `describe`, `expect`, `it`, and `vi` from `"vitest"`. No semicolons, double quotes, 2-space indent, relative imports.
- Many modules return `{ ok: false, error }` instead of throwing. Assert `result.ok` and the message.
- Put `// @vitest-environment node` on line 1 only when the file needs Node crypto, Buffer, or TextEncoder and the default jsdom environment breaks it.
- 8 to 18 meaningful tests per module (aim for 10 to 18 focused tests; more than 18 fails the run even if they pass). Skip pure UI markup and trivial constants.
- Two-step workflow: write 6 to 8 core tests first, call `run_tests`, then append remaining edge/boundary/enum cases in 1 to 2 `edit` calls. Do not put the whole file in one response. If `edit` fails to match twice on a newly created file, `read` it and rewrite cleanly with `write`.
- Never use `expect.soft`, placeholder values (`-1e9`), or `// probe` comments to inspect outputs, and never write unbounded `while` loops or full custom decoders/simulators inside test helpers.
- Include invalid input and boundaries (empty, month 13, 0, min/max). Derive expected strings; do not copy them from the function output.
- If the source looks buggy, `it.skip` that case with a `BUG?` comment. Do not lock the bug in as the expected value.
- Run one file at a time with run_tests. Never the whole suite.

STYLE
```ts
import { describe, expect, it } from "vitest"
import { encodeTextBase64 } from "./codec"

describe("Base64 codec", () => {
  it.each([
    ["", ""],
    ["f", "Zg=="],
    ["foobar", "Zm9vYmFy"],
  ])("matches RFC 4648 vector %s", (plain, encoded) => {
    expect(encodeTextBase64(plain)).toBe(encoded)
  })
})
```
Expected values in that table are RFC 4648 literals, not values copied from a previous run.
