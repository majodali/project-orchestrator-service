/**
 * The watch decision (P5-N033, "The five conditions"; specification
 * criterion 4): pure, synchronous, no I/O — mirrors `src/fire/
 * decide.ts`'s own split. The first four conditions are evaluated
 * over the live watches on the node a write touched; `quiet` is
 * excepted (the triager's hourly run evaluates it, P5-N044).
 *
 * What a write touched is read by diffing the state just before and
 * just after it, rather than by threading a signal through every
 * call site: a `task_close` on a `verify` step can move the *parent*
 * node to `done` while the task itself sits on the hidden check node
 * (`src/model/loop.ts`'s `closeOut`), so the one node a write's
 * journal line names at the top level is not always the whole story.
 * Diffing the two states catches every node a write actually moved.
 */

import type { Node, State, Task } from "../model/schema.js";
import type { LiveWatch } from "./ledger.js";
import type { WatchCondition } from "./schema.js";

export interface StageChange {
  readonly node: string;
  readonly from: Node["stage"];
  readonly to: Node["stage"];
}

export interface TaskOpenSignal {
  readonly node: string;
}

export interface TaskCloseSignal {
  readonly node: string;
  readonly status: Exclude<Task["status"], "open">;
}

export interface DecisionSignal {
  readonly node: string;
}

/** What one write changed, read by diffing `before` and `after`
 * (both at the write's own commit and its parent). */
export interface WriteDiff {
  readonly stageChanges: readonly StageChange[];
  readonly taskOpens: readonly TaskOpenSignal[];
  readonly taskCloses: readonly TaskCloseSignal[];
  readonly decisionOpens: readonly DecisionSignal[];
  readonly decisionCloses: readonly DecisionSignal[];
}

function nodesById(state: State): Map<string, Node> {
  return new Map(state.nodes.map((n) => [n.id, n]));
}

/** Everything one committing write changed, for the watch check to
 * match against the live watches on each node named here. `before`
 * and `after` need not be the same object graph; only `id`-keyed
 * fields are compared. */
export function diffForWatches(before: State, after: State): WriteDiff {
  const stageChanges: StageChange[] = [];
  const beforeNodes = nodesById(before);
  for (const n of after.nodes) {
    const prior = beforeNodes.get(n.id);
    if (prior !== undefined && prior.stage !== n.stage) {
      stageChanges.push({ node: n.id, from: prior.stage, to: n.stage });
    }
  }

  const taskOpens: TaskOpenSignal[] = [];
  const taskCloses: TaskCloseSignal[] = [];
  const beforeTasks = new Map(before.tasks.map((t) => [t.id, t]));
  for (const t of after.tasks) {
    const prior = beforeTasks.get(t.id);
    if (prior === undefined) {
      if (t.status === "open") taskOpens.push({ node: t.node });
      continue;
    }
    if (prior.status === "open" && t.status !== "open") {
      taskCloses.push({ node: t.node, status: t.status });
    }
  }

  const decisionOpens: DecisionSignal[] = [];
  const decisionCloses: DecisionSignal[] = [];
  const beforeDecisions = new Map(before.decisions.map((d) => [d.id, d]));
  for (const d of after.decisions) {
    const prior = beforeDecisions.get(d.id);
    if (prior === undefined) {
      if (d.node !== null) decisionOpens.push({ node: d.node });
      continue;
    }
    if (prior.chosen === null && d.chosen !== null && d.node !== null) {
      decisionCloses.push({ node: d.node });
    }
  }

  return { stageChanges, taskOpens, taskCloses, decisionOpens, decisionCloses };
}

export interface WatchFireMatch {
  readonly watch: LiveWatch;
  readonly cause: string;
}

/** Whether `condition` matches one `StageChange`/`TaskOpenSignal`/… —
 * `null` when it does not. */
function matchesStage(
  condition: WatchCondition,
  c: StageChange,
): string | null {
  if (condition.type !== "stage") return null;
  return condition.stages.includes(c.to) ? `stage reached ${c.to}` : null;
}

function matchesTaskOpen(condition: WatchCondition): string | null {
  if (condition.type !== "task") return null;
  // A status narrows a close only; an open always matches an
  // unnarrowed watch, never a narrowed one (the named statuses are
  // all close statuses).
  return condition.status === undefined ? "task opened" : null;
}

function matchesTaskClose(
  condition: WatchCondition,
  c: TaskCloseSignal,
): string | null {
  if (condition.type !== "task") return null;
  if (condition.status !== undefined && condition.status !== c.status) {
    return null;
  }
  return `task closed ${c.status}`;
}

function matchesDecision(
  condition: WatchCondition,
  action: string,
): string | null {
  if (condition.type !== "decision") return null;
  return `decision ${action}`;
}

/** The live watches `diff` makes come true, each with the cause to
 * record on its `watch-fired` line (specification criteria 4 and 6).
 * `quiet` and `pull-request` are never matched here: `quiet` is the
 * triager's own (P5-N044), and `pull-request` is matched where a
 * merge or a merge watch's close happens (`src/watch/run.ts`). */
export function watchesToFire(
  live: readonly LiveWatch[],
  diff: WriteDiff,
): WatchFireMatch[] {
  const out: WatchFireMatch[] = [];
  const byNode = new Map<string, LiveWatch[]>();
  for (const w of live) {
    const list = byNode.get(w.node);
    if (list) list.push(w);
    else byNode.set(w.node, [w]);
  }
  const forNode = (node: string): readonly LiveWatch[] =>
    byNode.get(node) ?? [];

  for (const change of diff.stageChanges) {
    for (const watch of forNode(change.node)) {
      const cause = matchesStage(watch.condition, change);
      if (cause !== null) out.push({ watch, cause });
    }
  }
  for (const open of diff.taskOpens) {
    for (const watch of forNode(open.node)) {
      const cause = matchesTaskOpen(watch.condition);
      if (cause !== null) out.push({ watch, cause });
    }
  }
  for (const close of diff.taskCloses) {
    for (const watch of forNode(close.node)) {
      const cause = matchesTaskClose(watch.condition, close);
      if (cause !== null) out.push({ watch, cause });
    }
  }
  for (const open of diff.decisionOpens) {
    for (const watch of forNode(open.node)) {
      const cause = matchesDecision(watch.condition, "opened");
      if (cause !== null) out.push({ watch, cause });
    }
  }
  for (const close of diff.decisionCloses) {
    for (const watch of forNode(close.node)) {
      const cause = matchesDecision(watch.condition, "closed");
      if (cause !== null) out.push({ watch, cause });
    }
  }
  return out;
}

/** The live watches a pull-request event makes come true (criterion
 * 4's fifth row's first half; the merge and merge-watch-close call
 * sites in `src/watch/run.ts` call this directly, since neither is a
 * state-file write `diffForWatches` would see). */
export function pullRequestWatchesToFire(
  live: readonly LiveWatch[],
  nodeId: string,
  cause: string,
): WatchFireMatch[] {
  return live
    .filter((w) => w.node === nodeId && w.condition.type === "pull-request")
    .map((watch) => ({ watch, cause }));
}

/** The live `quiet` watches whose node has gone unwritten for at
 * least their own stated minutes (specification, "The five
 * conditions": "evaluated... on the triager's hourly run only, the
 * owner's clock", P5-N044). `lastWriteByNode` is `src/fire/ledger.ts`'s
 * `lastStateWriteTimestamps`, read over the whole journal, not just
 * one write's diff — `quiet` is never matched in the write path
 * (`watchesToFire`, above). A node with no `state-written` line at
 * all falls back to the watch's own `setAt`, so a watch set on a node
 * that is somehow never written again still eventually fires rather
 * than waiting forever on a timestamp that does not exist. */
export function quietWatchesToFire(
  live: readonly LiveWatch[],
  lastWriteByNode: ReadonlyMap<string, string>,
  now: Date,
): WatchFireMatch[] {
  const out: WatchFireMatch[] = [];
  for (const watch of live) {
    if (watch.condition.type !== "quiet") continue;
    const lastWrite = lastWriteByNode.get(watch.node) ?? watch.setAt;
    const elapsedMinutes =
      (now.getTime() - new Date(lastWrite).getTime()) / 60_000;
    if (elapsedMinutes >= watch.condition.minutes) {
      out.push({
        watch,
        cause: `quiet for ${watch.condition.minutes} minutes`,
      });
    }
  }
  return out;
}
