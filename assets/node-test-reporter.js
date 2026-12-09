import fs from "node:fs";

/** node:test custom reporter. Writes leaf tests as JSON for pi-test-subagent. */
export default async function* reporter(source) {
  const tests = [];
  for await (const event of source) {
    if (event.type !== "test:pass" && event.type !== "test:fail" && event.type !== "test:skip") continue;
    const data = event.data ?? {};
    const details = data.details ?? {};
    if (details.type === "suite") continue;
    tests.push({
      name: data.name,
      status: event.type === "test:pass" ? "pass" : event.type === "test:fail" ? "fail" : "skip",
      error: details.error?.message ? String(details.error.message) : undefined,
      line: data.line,
      nesting: data.nesting ?? 0,
    });
  }
  const file = process.env.PI_TEST_SUBAGENT_NODE_REPORT;
  if (file) {
    const maxNesting = tests.reduce((max, test) => Math.max(max, test.nesting), 0);
    const leaves = tests.filter((test) => test.nesting === maxNesting);
    fs.writeFileSync(file, JSON.stringify({ tests: leaves.length ? leaves : tests }));
  }
  yield "";
}
