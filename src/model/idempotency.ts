/**
 * The idempotency ledger (P2-N171 criterion 3; P2-N206 criteria 1-2):
 * the `idempotent-result` line a write tool appends right after its
 * commit lands, when the caller gave an `idempotencyKey` — before the
 * slow, best-effort post-commit checks run, never only after them. A
 * repeat call naming the same tool and key, within
 * `IDEMPOTENCY_WINDOW_MINUTES`, is answered from this line instead of
 * running the write again — so a session whose first answer was lost
 * (the gateway's own error, a dropped connection, anything short of a
 * second genuine request) may resend with the same key rather than
 * stopping with its work half done, or risking a duplicate by blindly
 * retrying with none.
 *
 * `argsHash` (P2-N206 criterion 2) is `hashArgs` of the call's own
 * arguments, everything but `idempotencyKey` itself. A resend naming
 * the same tool and key is answered from the line only when its own
 * hash also matches; a mismatch is a different request reusing a key,
 * refused outright rather than run or silently answered from the old
 * line. A line from before this node carries no `argsHash` and is
 * treated as matching whatever the resend's own hash is — it is
 * already at most `IDEMPOTENCY_WINDOW_MINUTES` stale by the time this
 * ships.
 *
 * Parsing and hashing only, no I/O: src/stateTools.ts reads the journal
 * and hands its text here, and appends the line itself.
 */

import { createHash } from "node:crypto";

export const IDEMPOTENCY_WINDOW_MINUTES = 10;

export interface IdempotentResultLine {
  readonly ts: string;
  readonly tool: string;
  readonly key: string;
  readonly argsHash?: string;
  readonly result: Record<string, unknown>;
}

export function idempotentResultLine(line: IdempotentResultLine): string {
  return JSON.stringify({
    event: "idempotent-result",
    ts: line.ts,
    tool: line.tool,
    key: line.key,
    ...(line.argsHash !== undefined ? { argsHash: line.argsHash } : {}),
    result: line.result,
  });
}

/** A stable fingerprint of a call's own arguments: object keys sorted
 * recursively, so the same arguments hash the same way whatever order
 * a client sent them in. Not a security hash, just enough to tell "the
 * same call, resent" from "a new call that happens to reuse an old
 * key". */
function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value !== null && typeof value === "object") {
    const sorted: Record<string, unknown> = {};
    for (const k of Object.keys(value as Record<string, unknown>).sort()) {
      const v = (value as Record<string, unknown>)[k];
      if (v !== undefined) sorted[k] = canonicalize(v);
    }
    return sorted;
  }
  return value;
}

export function hashArgs(value: unknown): string {
  return createHash("sha256")
    .update(JSON.stringify(canonicalize(value)))
    .digest("hex");
}

function isString(value: unknown): value is string {
  return typeof value === "string";
}

function parseLine(raw: string): Record<string, unknown> | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : null;
}

/** Every `idempotent-result` line in the journal, in file order. A
 * line that is not JSON, or JSON missing a field the shape needs, is
 * skipped rather than thrown on — the same discipline every other
 * ledger parser in this codebase keeps. */
export function parseIdempotentResults(text: string): IdempotentResultLine[] {
  const out: IdempotentResultLine[] = [];
  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    if (line === "") continue;
    const obj = parseLine(line);
    if (obj === null) continue;
    if (
      obj.event === "idempotent-result" &&
      isString(obj.ts) &&
      isString(obj.tool) &&
      isString(obj.key) &&
      typeof obj.result === "object" &&
      obj.result !== null
    ) {
      out.push({
        ts: obj.ts,
        tool: obj.tool,
        key: obj.key,
        ...(isString(obj.argsHash) ? { argsHash: obj.argsHash } : {}),
        result: obj.result as Record<string, unknown>,
      });
    }
  }
  return out;
}

/** The latest line naming `tool` and `key`, within
 * `IDEMPOTENCY_WINDOW_MINUTES` of `now`, or null when there is none —
 * either because the key was never used, or because it was, but more
 * than ten minutes ago, when a repeat is a new request, not a resend.
 * Ignores `argsHash`: callers that must tell a resend from a reused key
 * naming different arguments use `latestIdempotentResultLine` instead. */
export function matchingIdempotentResult(
  lines: readonly IdempotentResultLine[],
  tool: string,
  key: string,
  now: Date,
): Record<string, unknown> | null {
  return latestIdempotentResultLine(lines, tool, key, now)?.result ?? null;
}

/** The latest line naming `tool` and `key`, within
 * `IDEMPOTENCY_WINDOW_MINUTES` of `now`, whole — so a caller can also
 * read its `argsHash` and tell a true resend from a reused key naming
 * different arguments (P2-N206 criterion 2). */
export function latestIdempotentResultLine(
  lines: readonly IdempotentResultLine[],
  tool: string,
  key: string,
  now: Date,
): IdempotentResultLine | null {
  // Compared as real instants, not as strings: a line's own `ts` may
  // or may not carry milliseconds (src/model/store.ts strips them from
  // most of its own timestamps but not every caller does), and the two
  // forms do not compare correctly against each other lexically.
  const cutoff = now.getTime() - IDEMPOTENCY_WINDOW_MINUTES * 60_000;
  let latest: IdempotentResultLine | null = null;
  for (const line of lines) {
    if (line.tool !== tool || line.key !== key) continue;
    if (new Date(line.ts).getTime() <= cutoff) continue;
    if (latest === null || line.ts > latest.ts) latest = line;
  }
  return latest;
}
