/**
 * The deployment wait (P5-N096 child A; D601): pure derivation over
 * the journal's `deployment-wait` and `deployment-wait-cleared` lines,
 * mirroring `src/fire/mergeWatch.ts`'s own split from its I/O. Never
 * which webhook delivery to act on, or whether to call GitHub — both
 * `src/webhook/route.ts`'s own job, since this trigger is a webhook
 * delivery, not a poll.
 */

import type {
  DeploymentWaitClearedLine,
  DeploymentWaitLine,
} from "./ledger.js";

export type OpenDeploymentWait = DeploymentWaitLine;

function waitKey(repository: string, runId: string): string {
  return `${repository}@${runId}`;
}

/** The open waits, oldest first: a `deployment-wait` line whose
 * `(repository, runId)` pair has no closing line (specification of
 * P5-N096, child A criterion 10) — derived from the journal alone,
 * nothing added to the state file. A line written twice, by a
 * redelivered `requested` webhook, shows once. */
export function openDeploymentWaits(
  opens: readonly DeploymentWaitLine[],
  closes: readonly DeploymentWaitClearedLine[],
): OpenDeploymentWait[] {
  const closed = new Set(closes.map((c) => waitKey(c.repository, c.runId)));
  const out: OpenDeploymentWait[] = [];
  const seen = new Set<string>();
  for (const line of opens) {
    const key = waitKey(line.repository, line.runId);
    if (closed.has(key) || seen.has(key)) continue;
    seen.add(key);
    out.push(line);
  }
  return out;
}

/** Whether `repository`/`runId` already has an open wait: the
 * webhook handler's own guard against writing a second
 * `deployment-wait` line for a run a redelivered `requested` event
 * names again (child A, criterion 7 — "written once per repository,
 * run and environment"). */
export function hasOpenDeploymentWait(
  opens: readonly DeploymentWaitLine[],
  closes: readonly DeploymentWaitClearedLine[],
  repository: string,
  runId: string,
): boolean {
  return openDeploymentWaits(opens, closes).some(
    (w) => w.repository === repository && w.runId === runId,
  );
}
