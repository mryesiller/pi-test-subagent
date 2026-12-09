import path from "node:path";
import type { Framework } from "./types.js";

export function defaultNamingPattern(framework: Framework): string {
  if (framework === "pytest") return "{dir}/test_{name}.py";
  return "{dir}/{name}.test.{ext}";
}

/** Suggest the test path for a source file. `sourceRel` is relative and posix. */
export function testPathFor(sourceRel: string, pattern: string): string {
  const rel = sourceRel.replace(/\\/g, "/").replace(/^\.\//, "");
  const dir = path.posix.dirname(rel);
  const base = path.posix.basename(rel);
  const dot = base.lastIndexOf(".");
  const ext = dot > 0 ? base.slice(dot + 1) : "";
  const name = ext ? base.slice(0, -(ext.length + 1)) : base;
  const dirToken = dir === "." ? "" : dir;
  let out = pattern.replaceAll("{name}", name).replaceAll("{ext}", ext || "txt");
  if (dirToken === "") out = out.replace("{dir}/", "").replaceAll("{dir}", "");
  else out = out.replaceAll("{dir}", dirToken);
  return out.replace(/\/{2,}/g, "/").replace(/^\//, "");
}
