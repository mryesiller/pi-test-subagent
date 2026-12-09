---
name: edge-case-checklists
description: Edge-case checklists for strings, Unicode, numbers, dates, empty input, collections, and invalid input. Use when choosing cases for a test file.
---
# Edge cases (pick what applies)

Strings: `""`, one character, whitespace, leading and trailing spaces, `\n` and `\r\n`, a long string, quotes, `<&>`.
Unicode: Turkish `İ ı ğ ş`, `é` vs `e\u0301`, emoji `🚀` (surrogate pair), CJK `北京`.
Numbers: 0, -0, negative, 1, `0.1 + 0.2` (toBeCloseTo), `MAX_SAFE_INTEGER`, NaN, Infinity.
Empty: `undefined`, `null`, `""`, `[]`, `{}` when the type allows them.
Collections: empty, one item, duplicates, already sorted, reverse sorted.
Invalid: wrong format, truncated input, out of range. Expect the error the source actually documents.
Bytes: empty buffer, length 1, values 0 and 255.
