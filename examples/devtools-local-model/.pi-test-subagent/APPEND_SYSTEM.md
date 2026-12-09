REPO FACTS (devtools.tools-style Next.js / TypeScript repo)
- Tool logic lives in `lib/<slug>.ts` or `lib/<slug>/*.ts`. UI is elsewhere; prefer `lib/` for the first tests.
- Tests sit next to the source: `lib/foo.ts` -> `lib/foo.test.ts`. Do not create a separate `__tests__` tree.
- Import `describe`, `expect`, `it`, and `vi` from `"vitest"`. No semicolons, double quotes, 2-space indent, relative imports.
- Many modules return `{ ok: false, error }` instead of throwing. Assert `result.ok` and the message.
- Put `// @vitest-environment node` on line 1 only when the file needs Node crypto, Buffer, or TextEncoder and the default jsdom environment breaks it.
- 8 to 25 meaningful tests per module. Skip pure UI markup and trivial constants.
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
