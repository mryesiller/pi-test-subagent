/** Letters and numbers only, compared by Unicode code point after lowercasing. */
export function isPalindrome(input: string): boolean {
  const chars = [...input.normalize("NFC").toLowerCase()].filter((char) => /\p{L}|\p{N}/u.test(char));
  for (let i = 0; i < chars.length / 2; i++) {
    if (chars[i] !== chars[chars.length - 1 - i]) return false;
  }
  return true;
}
