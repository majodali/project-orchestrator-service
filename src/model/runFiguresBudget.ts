/**
 * The figures block of a `run_read` answer, reduced over its own
 * budget (P6-N011, child A, criterion 10, F7), mirroring
 * `src/model/claimEnvelope.ts`'s own leaned-then-reduced pattern: a
 * fixed order of three stages, each applied only while still over
 * budget and logged only when it actually shrank the answer.
 */

import { ANSWER_BUDGETS, answerBytes } from "./answerBudgets.js";
import type { RunMeasures } from "./runMeasures.js";

export interface ReducedRunMeasures extends RunMeasures {
  /** Absent when nothing was reduced; one entry per stage applied,
   * naming the part reduced and how to read it in full. */
  shortened?: string[];
}

/**
 * Reduces `measures` in the fixed order the specification names —
 * the named tasks with no measured cost, then the per-node rework
 * rows, then the per-pull-request rows — only as far as `budgetBytes`
 * still requires.
 */
export function reduceRunMeasures(
  measures: RunMeasures,
  budgetBytes: number = ANSWER_BUDGETS.runFigures.bytes,
): ReducedRunMeasures {
  let noCostTasks = measures.usage.noCostTasks;
  let reworkPerNode = measures.rework.perNode;
  let byPullRequest = measures.usage.byPullRequest;
  const shortened: string[] = [];

  const current = (): RunMeasures => ({
    ...measures,
    rework: { ...measures.rework, perNode: reworkPerNode },
    usage: { ...measures.usage, noCostTasks, byPullRequest },
  });

  const overBudget = (): number =>
    answerBytes({
      ...current(),
      ...(shortened.length ? { shortened } : {}),
    }) - budgetBytes;

  const applyStage = (mutate: () => void, message: string): void => {
    if (overBudget() <= 0) return;
    const before = overBudget();
    mutate();
    if (overBudget() < before) shortened.push(message);
  };

  applyStage(() => {
    noCostTasks = [];
  }, "usage: the named tasks with no measured cost dropped, kept as a count only; read noCostCount on each row");

  applyStage(() => {
    reworkPerNode = {};
  }, "rework: the per-node rows dropped, kept as the total only; read inAll");

  applyStage(() => {
    byPullRequest = {};
  }, "usage: the per-pull-request rows dropped, kept as the per-role rows only");

  const result: ReducedRunMeasures = {
    ...current(),
    ...(shortened.length ? { shortened } : {}),
  };
  return result;
}
