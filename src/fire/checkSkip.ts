/**
 * A record of an after-commit check skipped for GitHub's rate limit
 * (node P2-N179, criterion 3): "the after-commit checks ... are
 * skipped first, so writes by sessions and the owner keep going; a
 * skipped check is journalled and runs on a later write."
 *
 * Skipping must itself cost no GitHub call — the point is to stop
 * calling GitHub while the allowance is low — so a skip is only kept
 * in memory here, never committed on the spot. It is journalled the
 * next time any write append a line anyway (`flushPendingCheckSkips`,
 * called by `stateTools.ts`'s `checkFire`/`checkTriager` and
 * `view/routes.ts`'s own `checkFire` once the allowance is no longer
 * low): one batched commit for however many skips piled up, not one
 * per skip. The check itself is never specially re-armed — it simply
 * runs again, normally, the next time its ordinary call site runs
 * with the allowance no longer low.
 */

import type { StateStore } from "../model/store.js";

export interface PendingCheckSkip {
  readonly ts: string;
  /** `"backlog-drain"` (node P2-N289, criterion 9): the checks run's
   * own deferred-checks backlog drain, skipped below
   * `LOW_ALLOWANCE_SHARE` the same way the fire and triager checks
   * already are. `"heartbeat"` (node P2-N293, criterion 6): a tick's
   * own fire check, skipped the same way. Nothing in this repository
   * or majodali/project-orchestrator reads a `check-skipped` line's
   * `check` field back out of the journal (grep of `check-skipped`
   * over both trees, 2026-12-14) — only this type names the kinds. */
  readonly check: "fire" | "triager" | "backlog-drain" | "heartbeat";
  readonly reason: string;
}

let pending: PendingCheckSkip[] = [];

export function recordSkippedCheck(
  check: PendingCheckSkip["check"],
  reason: string,
  now: Date,
): void {
  pending.push({
    ts: now.toISOString().replace(/\.\d{3}Z$/, "Z"),
    check,
    reason,
  });
}

/** Test-only: the skips recorded so far, without clearing them. */
export function peekPendingCheckSkips(): readonly PendingCheckSkip[] {
  return pending;
}

/** Test-only: back to none pending. */
export function resetPendingCheckSkipsForTests(): void {
  pending = [];
}

/**
 * Commits every pending skip as one batch of `check-skipped` journal
 * lines, oldest first, and clears the pending list. A no-op — no
 * GitHub call — when nothing is pending, which is the ordinary case.
 */
export async function flushPendingCheckSkips(store: StateStore): Promise<void> {
  if (pending.length === 0) return;
  const toFlush = pending;
  pending = [];
  await store.appendJournalLine(
    `${toFlush.length} check(s) skipped for GitHub's rate limit, now recorded`,
    () =>
      toFlush
        .map((skip) =>
          JSON.stringify({
            ts: skip.ts,
            event: "check-skipped",
            check: skip.check,
            reason: skip.reason,
          }),
        )
        .join("\n"),
  );
}
