/**
 * The open `merge-watch-failed` reports a landing or node page shows
 * beside the commit-check line (P2-N080, C2): joined from the journal
 * alone, against the decisions the page already read from the state
 * file — no GitHub call of its own (criterion 4).
 */

import { parseJournal } from "../fire/ledger.js";
import type { Decision } from "../model/schema.js";

export interface FailedWatch {
  readonly repository: string;
  readonly sha: string;
  readonly node: string;
  readonly pr: string;
  readonly decision: string;
  readonly failing: readonly { name: string; detailsUrl: string | null }[];
}

function watchKey(repository: string, sha: string): string {
  return `${repository}@${sha}`;
}

/**
 * Every `merge-watch-failed` close whose decision still stands open
 * (criterion 3), each joined to the `merge-watch` line that opened it,
 * for the node and pull request it names. A close with no `decision`
 * (a duplicate recorded after a crash, P2-N080 criterion 11), one
 * whose decision cannot be found, or one with no matching opening
 * line carries nothing worth showing and is left out.
 */
export function openFailedWatches(
  journalText: string,
  decisions: readonly Decision[],
): FailedWatch[] {
  const { mergeWatchOpens, mergeWatchCloses } = parseJournal(journalText);
  const opens = new Map(
    mergeWatchOpens.map((o) => [watchKey(o.repository, o.sha), o] as const),
  );
  const byId = new Map(decisions.map((d) => [d.id, d] as const));
  const out: FailedWatch[] = [];
  for (const close of mergeWatchCloses) {
    if (close.event !== "merge-watch-failed" || close.decision === undefined) {
      continue;
    }
    const decision = byId.get(close.decision);
    if (decision === undefined || decision.chosen !== null) continue;
    const opened = opens.get(watchKey(close.repository, close.sha));
    if (opened === undefined) continue;
    out.push({
      repository: close.repository,
      sha: close.sha,
      node: opened.node,
      pr: opened.pr,
      decision: close.decision,
      failing: close.failing ?? [],
    });
  }
  return out;
}

/** The subset naming one node, for its own page (criterion 2). */
export function failedWatchesForNode(
  watches: readonly FailedWatch[],
  nodeId: string,
): FailedWatch[] {
  return watches.filter((w) => w.node === nodeId);
}
