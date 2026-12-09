# Sample TypeScript + Vitest fixture

A tiny project used to try `pi-test-subagent` and as a shape for a project profile. `src/palindrome.ts` already has tests.

```bash
npm install
npx pi-test-subagent --root . src/palindrome.ts
```

From the repository root, after `npm install` and `npm run build`:

```bash
node dist/cli.js --root examples/sample-ts-vitest --model <provider/id> src/palindrome.ts
```
