/**
 * The time budget a write's post-commit checks (fire, watch, run-done,
 * triager) run under (P2-N171, criterion 1): the gateway's own
 * integration limit (29s, template.yaml) means a write that answers
 * only once every check has finished can itself time out — committed
 * correctly, but answered `{"message":"Internal Server Error"}` —
 * whenever those checks run long. `remainingBudgetMs` turns the
 * Lambda context's own remaining time into how much of it the checks
 * may still spend, leaving `marginMs` free to build and send the
 * response; `raceWithTimeout` runs one check against that budget,
 * answering whether it finished in time.
 *
 * Outside Lambda (local dev, every test that gives no
 * `getRemainingTimeMs`), the budget is unbounded: nothing here changes
 * what already ran unconditionally.
 *
 * This module is the in-request fallback's own, by name and by origin
 * (P2-N171): node P2-N276 has `src/model/postCommitChecks.ts` call
 * `remainingBudgetMs` and `raceWithTimeout` on a queued checks run's
 * behalf too, with that run's own, smaller margin
 * (`CHECKS_RUN_MARGIN_MS`, `src/checks/consumer.ts`) passed in beside
 * the fallback's own `CHECK_TIME_MARGIN_MS` below — one generic budget,
 * two callers, so neither can drift from the other's idea of "out of
 * time".
 */

/** Left free, after the checks' own budget, to build and send the
 * response and to append a `checks-deferred` line if the checks ran
 * out of room — never counted against the checks themselves. */
export const CHECK_TIME_MARGIN_MS = 5000;

/** How much of the caller's remaining time the checks may still
 * spend: `getRemainingTimeMs()` less `marginMs`, floored at zero.
 * `Infinity` in and `Infinity` out — the no-deadline case every
 * existing test exercises, firing a client's Lambda context never
 * supplied. */
export function remainingBudgetMs(
  getRemainingTimeMs: () => number,
  marginMs: number,
): number {
  const remaining = getRemainingTimeMs();
  if (!Number.isFinite(remaining)) return Number.POSITIVE_INFINITY;
  return Math.max(0, remaining - marginMs);
}

/**
 * Runs `fn`, answering its own result when it settles before
 * `budgetMs` passes, or `false` when the budget runs out first — `fn`
 * keeps running in the background either way (nothing here cancels
 * it), but nothing further awaits it. `fn` is expected to answer
 * whether it completed (never to reject); a rejection is treated the
 * same as running out of time, so one check's defect never stops the
 * write it follows from answering.
 */
export async function raceWithTimeout(
  fn: () => Promise<boolean>,
  budgetMs: number,
): Promise<boolean> {
  let resolveTimeout: (value: boolean) => void;
  const timedOut = new Promise<boolean>((resolve) => {
    resolveTimeout = resolve;
  });
  const timer = setTimeout(() => resolveTimeout(false), budgetMs);
  try {
    return await Promise.race([fn().catch(() => false), timedOut]);
  } finally {
    clearTimeout(timer);
  }
}
