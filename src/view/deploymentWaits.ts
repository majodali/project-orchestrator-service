/**
 * The open deployment waits a plan page shows (P5-N096 child A):
 * joined from the journal alone against every `merge-watch` line ever
 * opened, open or closed (specification, "The node a wait belongs
 * to" — a wait routinely outlives the merge watch that would name its
 * node, which closes at the 60-minute verdict bound at the latest) —
 * no GitHub call of its own, mirroring `src/view/mergeWatchFailures.ts`.
 */

import { openDeploymentWaits } from "../fire/deploymentWait.js";
import { parseJournal } from "../fire/ledger.js";

export interface DeploymentWait {
  readonly repository: string;
  readonly runId: string;
  readonly workflow: string;
  readonly environment: string;
  readonly sha: string;
  readonly url: string;
  /** When the wait opened: a row's own "how long it has waited". */
  readonly since: string;
  /** The node whose merge produced this wait's head commit, or null
   * when no `merge-watch` line names it (a `workflow_dispatch` run,
   * or a merge the owner made by hand). */
  readonly node: string | null;
}

/** Every open deployment wait at this journal text, each joined to
 * the node its head commit belongs to, when one is named. */
export function openWaitsFromJournal(journalText: string): DeploymentWait[] {
  const { deploymentWaitOpens, deploymentWaitCloses, mergeWatchOpens } =
    parseJournal(journalText);
  const open = openDeploymentWaits(deploymentWaitOpens, deploymentWaitCloses);
  return open.map((w) => {
    const matched = mergeWatchOpens.find((m) => m.sha === w.sha);
    return {
      repository: w.repository,
      runId: w.runId,
      workflow: w.workflow,
      environment: w.environment,
      sha: w.sha,
      url: w.url,
      since: w.ts,
      node: matched ? matched.node : null,
    };
  });
}

/** The subset naming one node, for its own page (child B's own use,
 * mirroring `failedWatchesForNode`). */
export function waitsForNode(
  waits: readonly DeploymentWait[],
  nodeId: string,
): DeploymentWait[] {
  return waits.filter((w) => w.node === nodeId);
}
