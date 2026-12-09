/** Match a relative posix path against a glob. Supports `*`, `?`, and `**`. */
export function matchGlob(pattern: string, relPosix: string): boolean {
  return globToRegExp(pattern).test(relPosix);
}

export function matchAnyGlob(patterns: readonly string[], relPosix: string): boolean {
  return patterns.some((pattern) => matchGlob(pattern, relPosix));
}

function globToRegExp(pattern: string): RegExp {
  const src = pattern.replace(/\\/g, "/");
  let out = "^";
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === "*" && src[i + 1] === "*") {
      if (src[i + 2] === "/") {
        out += "(?:.*/)?";
        i += 2;
        continue;
      }
      out += ".*";
      i += 1;
      continue;
    }
    if (c === "*") {
      out += "[^/]*";
      continue;
    }
    if (c === "?") {
      out += "[^/]";
      continue;
    }
    if ("\\^$+?.()|[]{}".includes(c)) {
      out += `\\${c}`;
      continue;
    }
    out += c;
  }
  out += "$";
  return new RegExp(out);
}
