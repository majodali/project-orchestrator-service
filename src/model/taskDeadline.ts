/**
 * A task's deadline (P2-N261/P2-N271, specification §5): the time
 * past which the service closes an open task `stale`. Pure, no I/O —
 * `src/stateTools.ts`'s `task_next` and `src/triager/run.ts`'s
 * `runTaskQuietCheck` each read the journal and the settings
 * themselves and hand the results here, so the two quiet paths never
 * disagree about what the rule is.
 */

import { lastStateWriteTimestampsByTask } from "../fire/ledger.js";
import type { Node, State, Task } from "./schema.js";
import type { TaskLivenessSettings } from "./taskLiveness.js";

/** A task open longer than this is closed as stale, whatever the
 * window or a reported ETA say (D653): the cap stays absolute. */
export const TASK_TIME_LIMIT_HOURS = 24;

/** Which of the three rules set a deadline (specification §13): the
 * window, a reported ETA, or the 24-hour cap. */
export type DeadlineFrom = "window" | "eta" | "cap";

/** Where a task's last activity came from: its own `opened`, the
 * journal's last state write naming it, or its last progress
 * report. */
export type LastActivityFrom = "opened" | "write" | "report";

/** Where the estimate behind a deadline's window came from: the
 * node's own `estimateMinutes` (only read for the `execute` step), or
 * the settings' `defaultEstimateMinutes`. */
export type EstimateFrom = "node" | "default";

/** A task's deadline, with every number its callers need to name it —
 * the improvement entry, the stale refusal, `task_progress`'s answer
 * and the view — so none of them recomputes any of it. */
export interface Deadline {
  readonly task: string;
  readonly at: string;
  readonly from: DeadlineFrom;
  readonly windowMinutes: number;
  readonly estimateMinutes: number;
  readonly estimateFrom: EstimateFrom;
  readonly lastActivity: string;
  readonly lastActivityFrom: LastActivityFrom;
}

/** `at` plus `minutes`, as a timestamp in this file's own format —
 * no milliseconds, matching `src/model/schema.ts`'s `timestamp`
 * (every other module here keeps its own `isoNoMillis`; this is
 * this one's). */
function isoPlusMinutes(at: string, minutes: number): string {
  return new Date(new Date(at).getTime() + minutes * 60_000)
    .toISOString()
    .replace(/\.\d{3}Z$/, "Z");
}

/**
 * `task`'s deadline, computed from `node` (its own, when the task's
 * step is `execute`), `lastWriteByTask` (`src/fire/ledger.ts`'s
 * `lastStateWriteTimestampsByTask`, the journal's `state-written`
 * lines by task) and the settings. `null`, so the task is never
 * closed, when it is not `open` or its `opened` is null — an imported
 * task carries no clock.
 */
export function taskDeadline(
  task: Task,
  node: Node | undefined,
  lastWriteByTask: ReadonlyMap<string, string>,
  settings: TaskLivenessSettings,
): Deadline | null {
  if (task.status !== "open" || task.opened === null) return null;

  const capAt = isoPlusMinutes(task.opened, TASK_TIME_LIMIT_HOURS * 60);

  let lastActivity: { at: string; from: LastActivityFrom } = {
    at: task.opened,
    from: "opened",
  };
  const write = lastWriteByTask.get(task.id);
  if (write !== undefined && write > lastActivity.at) {
    lastActivity = { at: write, from: "write" };
  }
  if (task.lastUpdate !== undefined && task.lastUpdate.at > lastActivity.at) {
    lastActivity = { at: task.lastUpdate.at, from: "report" };
  }

  const estimateFrom: EstimateFrom =
    task.step === "execute" && node?.estimateMinutes !== undefined
      ? "node"
      : "default";
  const estimateMinutes =
    estimateFrom === "node"
      ? node!.estimateMinutes!
      : settings.defaultEstimateMinutes;
  const windowMinutes = Math.max(
    estimateMinutes * settings.estimateFactor,
    settings.minQuietMinutes,
  );

  const base: Omit<Deadline, "at" | "from"> = {
    task: task.id,
    windowMinutes,
    estimateMinutes,
    estimateFrom,
    lastActivity: lastActivity.at,
    lastActivityFrom: lastActivity.from,
  };

  // Disabled: the deadline is the cap and nothing else is taken
  // (specification §5, step 2) — today's rule exactly.
  if (!settings.enabled) {
    return { ...base, at: capAt, from: "cap" };
  }

  let at = isoPlusMinutes(lastActivity.at, windowMinutes);
  let from: DeadlineFrom = "window";

  const etaAt = task.lastUpdate?.etaAt ?? null;
  if (etaAt !== null) {
    const etaWithGrace = isoPlusMinutes(etaAt, settings.etaGraceMinutes);
    if (etaWithGrace > at) {
      at = etaWithGrace;
      from = "eta";
    }
  }

  // The cap wins (D653): 24 hours stays absolute whatever ETA was
  // reported.
  if (at > capAt) {
    at = capAt;
    from = "cap";
  }

  return { ...base, at, from };
}

/** Every open task past its deadline at `now`, by `taskDeadline`
 * above, one per task. */
export function tasksPastDeadline(
  state: State,
  now: Date,
  lastWriteByTask: ReadonlyMap<string, string>,
  settings: TaskLivenessSettings,
): Deadline[] {
  const nodesById = new Map(state.nodes.map((n) => [n.id, n]));
  const nowMs = now.getTime();
  const out: Deadline[] = [];
  for (const task of state.tasks) {
    if (task.status !== "open") continue;
    const deadline = taskDeadline(
      task,
      nodesById.get(task.node),
      lastWriteByTask,
      settings,
    );
    if (deadline !== null && new Date(deadline.at).getTime() <= nowMs) {
      out.push(deadline);
    }
  }
  return out;
}

/** Every open task of `tasks`'s own `Deadline`, by task id — for a
 * node's page and panel (P2-N272, specification §9), which show one
 * row per open task and need the same number `task_next`'s own
 * close reads, never recomputed. `tasks` are a node's own, so `node`
 * is the one node whose `estimateMinutes` every `execute` task among
 * them reads. Absent when `journalText` is null (the page skipped
 * the read) or a task carries no clock (`taskDeadline`'s own `opened`
 * null). */
export function openTaskDeadlines(
  tasks: readonly Task[],
  node: Node,
  journalText: string | null,
  settings: TaskLivenessSettings,
): Map<string, Deadline> {
  const out = new Map<string, Deadline>();
  if (journalText === null) return out;
  const lastWriteByTask = lastStateWriteTimestampsByTask(journalText);
  for (const t of tasks) {
    if (t.status !== "open") continue;
    const deadline = taskDeadline(t, node, lastWriteByTask, settings);
    if (deadline !== null) out.set(t.id, deadline);
  }
  return out;
}
