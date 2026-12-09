import fs from "node:fs";
import path from "node:path";
import type { RunRecord, Tracker } from "./settle.js";
import type { Diagnostics, SkippedTarget, Violation } from "./types.js";

export interface FileDetail {
  warnings: string[];
  passedCount: number;
  skipped: number;
  error?: boolean;
}

/** Snapshot the extension updates after every tool call so a killed process can still be reported. */
export interface SessionState {
  version: 1;
  edits: [string, number][];
  runs: [string, RunRecord][];
  actions: [string, "created" | "edited"][];
  details: [string, FileDetail][];
  violations: Violation[];
  skippedTargets: SkippedTarget[];
  diagnostics: Diagnostics;
  /** Full runs that did not pass. Omitted snapshots count as 0. */
  failedAttempts?: number;
}

export function emptyDiagnostics(now = Date.now()): Diagnostics {
  return { attempts: 0, startedAt: now, notes: [] };
}

export function writeSession(file: string, state: SessionState): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state));
  fs.renameSync(tmp, file);
}

export function readSession(file: string): SessionState | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as SessionState;
    if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.edits)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function trackerFromSession(state: SessionState): Tracker {
  let seq = 0;
  for (const [, value] of state.edits) seq = Math.max(seq, value);
  for (const [, run] of state.runs) seq = Math.max(seq, run.seq);
  return { seq, edits: new Map(state.edits), runs: new Map(state.runs), nudges: 0, failedAttempts: state.failedAttempts ?? 0 };
}
