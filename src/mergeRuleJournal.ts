/**
 * The `merge-rule-finished` journal line (docs/plans/
 * p6-n008-merge-rule-on-a-node.md; the specification, "The journal
 * line"): one line per node finished while its effective merge rule
 * is `owner-approves`, naming the rule and which of the three paths
 * finished it — `accept` (the view's accept-review), `hand-merge`
 * (`merge_rule_check` noticing one) or `instruction` (`node_update`
 * with `ownerInstruction`). Never conflated with the node's own
 * commit: appended after the write, as `appendMergeWatchLines`
 * appends its own lines (P2-N080).
 */

import type { MergeRule } from "./model/loop.js";
import type { StateStore } from "./model/store.js";

export type MergeRuleFinishPath = "accept" | "hand-merge" | "instruction";

export interface MergeRuleFinishedLine {
  ts: string;
  node: string;
  rule: MergeRule;
  path: MergeRuleFinishPath;
}

export function mergeRuleFinishedLine(line: MergeRuleFinishedLine): string {
  return JSON.stringify({ event: "merge-rule-finished", ...line });
}

/** Appends one `merge-rule-finished` line for `node`, in its own
 * commit, after the write that finished it. */
export async function appendMergeRuleFinishedLine(
  store: StateStore,
  node: string,
  rule: MergeRule,
  path: MergeRuleFinishPath,
  now: Date,
): Promise<void> {
  const ts = now.toISOString().replace(/\.\d{3}Z$/, "Z");
  await store.appendJournalLine(`${node}: merge rule finished (${path})`, () =>
    mergeRuleFinishedLine({ ts, node, rule, path }),
  );
}
