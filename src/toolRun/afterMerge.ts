/**
 * The after-merge tool point's own open runs (P6-N007, child A4;
 * docs/specs/p6-n007-tool-points-in-the-service.md, Criteria of child
 * A4): pure derivation over the tool-run journal, mirroring
 * `src/fire/mergeWatch.ts`'s own split from its I/O
 * (`src/fire/run.ts`'s `runAfterMergeToolCheck`). A run's commit is
 * read once per check, oldest merge first, up to its own read cap —
 * a separate budget from the merge watch's, so tool runs and merge
 * watches cannot starve each other (criterion 4).
 */

import type { ToolRunClosedLine, ToolRunLine } from "./ledger.js";

/** At most this many open `afterMerge` tool runs are read per check,
 * oldest merge first — the after-merge tool point's own cap, equal in
 * size to `MERGE_WATCH_READ_CAP` but counted separately (criterion
 * 4). One left unread past the verdict bound by the cap closes
 * `unread` with no GitHub call, reported in one decision naming how
 * many, never one per run (criterion 7). */
export const AFTER_MERGE_TOOL_READ_CAP = 10;

/** The open `afterMerge` tool runs, oldest merge first (file order):
 * a `tool-run` line of point `afterMerge` whose identifier has no
 * closing line yet, latest open per identifier when more than one was
 * ever written for it. */
export function openAfterMergeToolRuns(
  opens: readonly ToolRunLine[],
  closes: readonly ToolRunClosedLine[],
): ToolRunLine[] {
  const closedIds = new Set(closes.map((c) => c.identifier));
  const order: string[] = [];
  const latest = new Map<string, ToolRunLine>();
  for (const line of opens) {
    if (line.point !== "afterMerge") continue;
    if (closedIds.has(line.identifier)) continue;
    if (!latest.has(line.identifier)) order.push(line.identifier);
    latest.set(line.identifier, line);
  }
  return order.map((id) => latest.get(id)!);
}

/** A run's age in minutes at `now`, from its own `ts` (the dispatch
 * time, which for the after-merge point is the merge's own time). */
export function toolRunAgeMinutes(run: ToolRunLine, now: Date): number {
  return (now.getTime() - new Date(run.ts).getTime()) / 60_000;
}
