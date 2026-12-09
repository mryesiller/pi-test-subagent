import { describe, expect, it } from "vitest";
import { isPalindrome } from "./palindrome.ts";

describe("isPalindrome", () => {
  it("accepts an empty string", () => {
    expect(isPalindrome("")).toBe(true);
  });

  it("ignores spaces and punctuation", () => {
    // n-a-v-a-n reversed is itself
    expect(isPalindrome("A man, a plan, a canal: Panama")).toBe(true);
  });

  it("rejects a non-palindrome", () => {
    expect(isPalindrome("ab")).toBe(false);
  });

  it("does not treat ASCII i and Turkish dotless ı as the same letter", () => {
    // U+0069 and U+0131 stay distinct after lowercasing.
    expect(isPalindrome("iı")).toBe(false);
    expect(isPalindrome("kayak")).toBe(true);
  });

  it("ignores emoji", () => {
    expect(isPalindrome("a🚀a")).toBe(true);
    expect(isPalindrome("a🚀b")).toBe(false);
  });
});
