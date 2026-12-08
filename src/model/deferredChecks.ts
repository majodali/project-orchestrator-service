/**
 * The deferred-checks ledger (P2-N171, criteria 1 and 2): the
 * `checks-deferred` line a write appends when its time budget
 * (src/model/checkBudget.ts) runs out before every post-commit check —
 * fire, watch, run-done, triager (src/stateTools.ts's `afterWrite`) —
 * has run, or one of them fails; and the `checks-resumed` line a later
 * write's own checks append when they finish what an earlier one could
 * not. No fire, watch, run-done or triager check is lost for good:
 * every write's own checks first resume whatever an earlier write left
 * pending (`pendingDeferredChecks`), before running their own.
 *
 * Parsing only, no I/O: src/stateTools.ts reads the journal and hands
 * its text here.
 *
 * This module is the in-request fallback's own, by name and by origin
 * (P2-N171): node P2-N276 has `src/model/postCommitChecks.ts` call
 * `pendingDeferredChecks` and `checksResumedLine` on a queued checks
 * run's behalf too, and that run (`src/checks/consumer.ts`) calls
 * `checksDeferredLine` directly, the same way `src/stateTools.ts`'s
 * fallback does, for its own fifth-receive line — one ledger, read and
 * written the same way by both.
 */

export const CHECK_KINDS = ["fire", "watch", "run-done", "triager"] as const;
export type CheckKind = (typeof CHECK_KINDS)[number];

function isString(value: unknown): value is string {
  return typeof value === "string";
}

function isCheckKind(value: unknown): value is CheckKind {
  return (
    typeof value === "string" &&
    (CHECK_KINDS as readonly string[]).includes(value)
  );
}

function isCheckKindArray(value: unknown): value is CheckKind[] {
  return Array.isArray(value) && value.length > 0 && value.every(isCheckKind);
}

/** Opened when a write's checks could not all finish within budget, or
 * one of them failed (P2-N171, criterion 2): `sha` and `parentSha` are
 * the write's own — what `watch` and `run-done` need to resume the one
 * diff they would otherwise only ever see once. `session` is the
 * session whose write this followed, the same one `afterWrite` would
 * have passed each check. */
export interface ChecksDeferredLine {
  readonly ts: string;
  readonly sha: string;
  readonly parentSha: string;
  readonly session: string | null;
  readonly checks: readonly CheckKind[];
}

/** Closes however much of one `ChecksDeferredLine` a later write's
 * checks finished — `checks` may be a subset, when that write's own
 * budget ran out partway through resuming it too. */
export interface ChecksResumedLine {
  readonly ts: string;
  readonly sha: string;
  readonly parentSha: string;
  readonly checks: readonly CheckKind[];
}

export function checksDeferredLine(line: ChecksDeferredLine): string {
  return JSON.stringify({ event: "checks-deferred", ...line });
}

export function checksResumedLine(line: ChecksResumedLine): string {
  return JSON.stringify({ event: "checks-resumed", ...line });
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

export interface ParsedChecksLedger {
  readonly deferred: readonly ChecksDeferredLine[];
  readonly resumed: readonly ChecksResumedLine[];
}

/** Every `checks-deferred` and `checks-resumed` line in the journal, in
 * file order. A line that is not JSON, or JSON missing a field either
 * shape needs, is skipped rather than thrown on (the same discipline
 * `src/fire/ledger.ts`'s own `parseJournal` keeps): the service reads
 * what it itself wrote, but still as data, not trusted blindly. */
export function parseChecksLedger(text: string): ParsedChecksLedger {
  const deferred: ChecksDeferredLine[] = [];
  const resumed: ChecksResumedLine[] = [];
  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    if (line === "") continue;
    const obj = parseLine(line);
    if (obj === null) continue;
    if (
      obj.event === "checks-deferred" &&
      isString(obj.ts) &&
      isString(obj.sha) &&
      isString(obj.parentSha) &&
      isCheckKindArray(obj.checks)
    ) {
      deferred.push({
        ts: obj.ts,
        sha: obj.sha,
        parentSha: obj.parentSha,
        session: isString(obj.session) ? obj.session : null,
        checks: obj.checks,
      });
    } else if (
      obj.event === "checks-resumed" &&
      isString(obj.ts) &&
      isString(obj.sha) &&
      isString(obj.parentSha) &&
      isCheckKindArray(obj.checks)
    ) {
      resumed.push({
        ts: obj.ts,
        sha: obj.sha,
        parentSha: obj.parentSha,
        checks: obj.checks,
      });
    }
  }
  return { deferred, resumed };
}

export interface PendingDeferredEntry {
  readonly sha: string;
  readonly parentSha: string;
  readonly session: string | null;
  readonly checks: readonly CheckKind[];
}

/**
 * Every `checks-deferred` line whose checks are not all covered yet by
 * a later `checks-resumed` line of the same `sha` and `parentSha`,
 * each narrowed to only the checks still outstanding, in file order —
 * the oldest deferral first, so a quiet write works through the
 * backlog in the order it piled up.
 */
export function pendingDeferredChecks(
  deferred: readonly ChecksDeferredLine[],
  resumed: readonly ChecksResumedLine[],
): PendingDeferredEntry[] {
  const out: PendingDeferredEntry[] = [];
  for (const d of deferred) {
    const done = new Set<CheckKind>();
    for (const r of resumed) {
      if (r.sha === d.sha && r.parentSha === d.parentSha) {
        for (const k of r.checks) done.add(k);
      }
    }
    const checks = d.checks.filter((k) => !done.has(k));
    if (checks.length > 0) {
      out.push({
        sha: d.sha,
        parentSha: d.parentSha,
        session: d.session,
        checks,
      });
    }
  }
  return out;
}
