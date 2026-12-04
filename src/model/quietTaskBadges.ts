/**
 * The quiet-task badge a node's tasks table shows (P2-N211, criterion
 * 3): the triager's own `task-quiet-raised` journal lines, joined
 * against each task's own latest write — no GitHub call of its own,
 * the journal already read for the page's other journal-derived
 * panels (`src/view/mergeWatchFailures.ts`'s own pattern). A task
 * shows no badge once it has written since its last raise, or once it
 * is no longer open: the view never recomputes "now minus last write"
 * itself, so a task's badge is exactly what the triager last recorded
 * for it, never fresher and never guessed.
 *
 * Kept in `src/model/` rather than `src/view/`, even though its only
 * callers are view code: `src/view/nodePanel.ts` imports only
 * `./actions.ts`, `./html.ts`, `./parts.ts` and the model, never a
 * sibling page module (its own header comment) — the same reason
 * `src/model/decisionOrigins.ts` lives here rather than in the view.
 */

import { lastStateWriteTimestampsByTask } from "../fire/ledger.js";
import {
  latestTaskQuietRaised,
  parseTriagerJournal,
} from "../triager/ledger.js";
import type { Task } from "./schema.js";

export interface QuietTaskBadge {
  readonly minutesQuiet: number;
  readonly session: string | null;
}

/** Each of `tasks`'s current quiet badge, keyed by task id: absent
 * when `journalText` is null (the page skipped the read), the task
 * was never raised, the task has written since its latest raise, or
 * the task is no longer open. */
export function quietTaskBadges(
  journalText: string | null,
  tasks: readonly Task[],
): Map<string, QuietTaskBadge> {
  const out = new Map<string, QuietTaskBadge>();
  if (journalText === null) return out;
  const { taskQuietRaised } = parseTriagerJournal(journalText);
  if (taskQuietRaised.length === 0) return out;
  const latest = latestTaskQuietRaised(taskQuietRaised);
  const lastWriteByTask = lastStateWriteTimestampsByTask(journalText);
  for (const t of tasks) {
    if (t.status !== "open") continue;
    const raised = latest.get(t.id);
    if (raised === undefined) continue;
    const lastWrite = lastWriteByTask.get(t.id);
    if (lastWrite !== undefined && lastWrite > raised.ts) continue;
    out.set(t.id, {
      minutesQuiet: raised.minutesQuiet,
      session: raised.session,
    });
  }
  return out;
}
