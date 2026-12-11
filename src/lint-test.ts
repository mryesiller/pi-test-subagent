import type { LintWarning } from "./types.js";

const BLOCKING: ReadonlySet<LintWarning["code"]> = new Set(["only", "snapshot", "tautology", "no-assert", "probe"]);

/** Static checks a weak model cannot be trusted to obey. These do not prove an expected value is independent. */
export function lintTestSource(source: string): LintWarning[] {
  const warnings: LintWarning[] = [];
  if (/\b(?:it|test|describe)\.only\s*\(|\bfit\s*\(|\bfdescribe\s*\(/.test(source)) {
    warnings.push({ code: "only", message: "`.only` (or fit/fdescribe) hides other tests. Remove it." });
  }
  if (/\btoMatch(?:Inline)?Snapshot\s*\(/.test(source)) {
    warnings.push({ code: "snapshot", message: "Snapshot assertions copy current output. Use an independent expected value." });
  }
  if (/expect\(\s*((?:[^()\n]|\([^()\n]*\))+)\s*\)\s*\.\s*(?:toBe|toEqual|toStrictEqual)\(\s*\1\s*\)/.test(source)) {
    warnings.push({ code: "tautology", message: "An expectation repeats the same expression on both sides (expect(fn(x)).toBe(fn(x)))." });
  }
  const expects =
    (source.match(/\bexpect(?:\.\w+)?\s*\(/g)?.length ?? 0) +
    (source.match(/\bassert(?:\.\w+)?\s*\(/g)?.length ?? 0) +
    (source.match(/^\s*assert\s+/gm)?.length ?? 0);
  const tests = source.match(/\b(?:it|test)\s*\(/g)?.length ?? 0;
  if (tests > 0 && expects < tests) {
    warnings.push({ code: "no-assert", message: `only ${expects} expect() calls for ${tests} tests: some tests assert nothing.` });
  }
  const weak = source.match(/\.toBe(?:Defined|Truthy|Falsy|Undefined)\(\)/g)?.length ?? 0;
  if (expects > 0 && weak * 2 >= expects) {
    warnings.push({ code: "weak", message: "many weak assertions (toBeDefined/toBeTruthy/toBeFalsy). Use concrete expected values." });
  }
  if (/\bexpect\.soft\s*\(|\/\/\s*probe\b/i.test(source)) {
    warnings.push({
      code: "probe",
      message: "Probe/soft assertion detected. Derive expected values from the spec or hand calculation instead of probing outputs.",
    });
  }
  return warnings;
}

export function lintBlocksPass(warnings: readonly LintWarning[]): boolean {
  return warnings.some((w) => BLOCKING.has(w.code));
}
