/**
 * The idempotency ledger (P2-N171, criterion 3): the `idempotent-result`
 * line a write tool appends after it answers, when the caller gave an
 * `idempotencyKey`. A repeat call naming the same tool and key, within
 * `IDEMPOTENCY_WINDOW_MINUTES`, is answered from this line instead of
 * running the write again — so a session whose first answer was lost
 * (the gateway's own error, a dropped connection, anything short of a
 * second genuine request) may resend with the same key rather than
 * stopping with its work half done, or risking a duplicate by blindly
 * retrying with none.
 *
 * Parsing only, no I/O: src/stateTools.ts reads the journal and hands
 * its text here, and appends the line itself once a write answers.
 */

export const IDEMPOTENCY_WINDOW_MINUTES = 10;

export interface IdempotentResultLine {
  readonly ts: string;
  readonly tool: string;
  readonly key: string;
  readonly result: Record<string, unknown>;
}

export function idempotentResultLine(line: IdempotentResultLine): string {
  return JSON.stringify({ event: "idempotent-result", ...line });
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
        result: obj.result as Record<string, unknown>,
      });
    }
  }
  return out;
}

/** The latest line naming `tool` and `key`, within
 * `IDEMPOTENCY_WINDOW_MINUTES` of `now`, or null when there is none —
 * either because the key was never used, or because it was, but more
 * than ten minutes ago, when a repeat is a new request, not a resend. */
export function matchingIdempotentResult(
  lines: readonly IdempotentResultLine[],
  tool: string,
  key: string,
  now: Date,
): Record<string, unknown> | null {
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
  return latest ? latest.result : null;
}
