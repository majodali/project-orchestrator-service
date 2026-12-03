/**
 * A node's run and its budget (docs/process/runs.md; P6-N010): pure
 * state over the plan model, no I/O — `src/fire/budgetRun.ts` reads
 * the journal and the settings and hands this module what it needs,
 * mirroring `src/fire/decide.ts`'s own split.
 */

import { childrenOf } from "./check.js";
import type { Node, State } from "./schema.js";
import type { RunFigures } from "./runLedger.js";

/** `nodeId` and every node beneath it, by identifier: the run's own
 * scope (P6-N010, "Reached"). */
export function nodeAndDescendants(
  state: State,
  nodeId: string,
): Set<string> {
  const children = childrenOf(state);
  const out = new Set<string>();
  const visit = (id: string): void => {
    if (out.has(id)) return;
    out.add(id);
    for (const c of children.get(id) ?? []) visit(c.id);
  };
  visit(nodeId);
  return out;
}

/** The distinct non-null `pr` of the tasks of `nodeIds`, counting only
 * tasks opened at or after `sinceTs` (P6-N010, "Reached"). */
export function distinctPullRequestsSince(
  state: State,
  nodeIds: ReadonlySet<string>,
  sinceTs: string,
): number {
  const prs = new Set<string>();
  for (const t of state.tasks) {
    if (!nodeIds.has(t.node)) continue;
    if (t.opened === null || t.opened < sinceTs) continue;
    if (t.pr !== null) prs.add(t.pr);
  }
  return prs.size;
}

/** Whether the service's clock has passed the end of `until` (a date)
 * in UTC: the moment that date's own day is over. */
export function untilPassed(until: string, now: Date): boolean {
  return now.getTime() >= Date.parse(`${until}T00:00:00.000Z`) + 86_400_000;
}

export interface BudgetStatus {
  readonly reached: boolean;
  readonly figures: RunFigures;
}

/** Whether `node`'s budget is reached, for the run that started at
 * `runStartedTs`: the distinct pull requests of the node and its
 * descendants since then reaching `pullRequests`, or `until` passed
 * (P6-N010, "Reached"). `node.budget` must be set. */
export function budgetStatus(
  state: State,
  node: Node,
  runStartedTs: string,
  now: Date,
): BudgetStatus {
  const budget = node.budget;
  if (!budget) return { reached: false, figures: { pullRequests: 0, untilPassed: false } };
  const scope = nodeAndDescendants(state, node.id);
  const pullRequests = distinctPullRequestsSince(state, scope, runStartedTs);
  const passedUntil = budget.until !== null && untilPassed(budget.until, now);
  const countReached =
    budget.pullRequests !== null && pullRequests >= budget.pullRequests;
  return {
    reached: countReached || passedUntil,
    figures: { pullRequests, untilPassed: passedUntil },
  };
}
