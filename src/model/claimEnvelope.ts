/**
 * The claim's envelope (P2-N081 §2-3, D237): everything `task_next`
 * and `task_open` answer besides the claimed node's own record,
 * leaned and then — only as far as the answer budget
 * (src/model/answerBudgets.ts) still requires — reduced in the
 * plan's stated order. The claimed node's own record is never
 * touched here (D137); no standing precedent is ever dropped by
 * identifier (D236).
 *
 * The caller passes the fields the envelope does not reduce
 * (`ancestors`, `documents`, `step`, `role`, `rework`, …) as
 * `fixedFields`, so the budget is measured over the whole envelope,
 * not just the parts this module varies. `outerFields` is for bytes
 * a claim's answer carries beside this module's return and the
 * claimed node's own record — a claim that is also a write's
 * `committed`, `branch`, `sha`, `parentSha`, `warnings`, and
 * `task_next`'s own `ref`, `sha`, `fetchedAt`, `staleClosed` and
 * `candidates` (F6, P2-N081 specification). They count toward the
 * budget — the budget bounds the whole answer less the claimed
 * node's record, not just the parts this module returns — but are
 * never themselves returned, since the caller already carries them.
 */

import { ANSWER_BUDGETS, answerBytes } from "./answerBudgets.js";
import { decisionsForTask, standingDecisions } from "./mutations.js";
import type { State, Task, TestResultEntry, ToolRunResult } from "./schema.js";
import {
  withholdDecisionRecord,
  type DecisionWithholding,
} from "./workerAccount.js";

const MAX_TASKS = 5;
const ANCESTOR_QUESTION_CUT = 120;
const ANCESTOR_CHOSEN_CUT = 300;
const STANDING_QUESTION_CUT = 100;
const STANDING_CHOSEN_CUT = 250;
const STANDING_CHOSEN_REDUCED_CUT = 120;

function cut(text: string, max: number): string {
  return text.length > max ? text.slice(0, max) : text;
}

function taskNumber(id: string): number {
  return Number(id.slice(1));
}

export interface EnvelopeTask {
  id: string;
  step: Task["step"];
  status: Task["status"];
  closed: string | null;
  pr: string | null;
  summary: string | null;
  /** This task's `atVerify` tool results (P6-N007, child A3,
   * criterion 9): absent when the task carries none. Present on a
   * `verify` task only. */
  toolRuns?: ToolRunResult[];
  /** This task's per-criterion test results (docs/specs/
   * p5-n128-test-result-on-a-criterion.md, What the close records):
   * absent when the task carries none. Present on a `verify` task
   * only. */
  testResults?: TestResultEntry[];
}

/** The ancestors' decisions, leaned (§2): never the four a standing
 * decision on the chain already answers in `standing` (F10). */
export interface EnvelopeDecision {
  id: string;
  node: string | null;
  question: string;
  source: string | null;
  chosen?: string;
  decided?: string | null;
  /** Present only when this decision no longer governs (P2-N129):
   * names the decision that does. */
  replacedBy?: string;
  /** Present only on a worker-raised decision of the verified node, in
   * a blind verify claim (P6-N069, criterion 4): `question`, `chosen`
   * and these three, all `WITHHELD`, with `parked` kept beside
   * `decided` and `source` above. */
  options?: string;
  default?: string;
  rationale?: string;
  ownerWords?: string;
  parked?: boolean;
  /** Present only when a worker-raised decision's own origin could not
   * be read (criterion 3): why it was withheld fail closed. */
  originUnreadable?: string;
}

export interface EnvelopeStanding {
  id: string;
  question: string;
  chosen: string;
  source: string | null;
}

export interface Envelope {
  tasks: EnvelopeTask[];
  tasksOmitted: number;
  decisions: EnvelopeDecision[];
  standing: EnvelopeStanding[];
  /** Absent when nothing was reduced; one entry per stage of §3
   * applied, naming the part reduced and how to read it in full. */
  shortened?: string[];
}

/** A node's own tasks, newest first (P6-N009, child A1: also used to
 * build the verified node's own tasks a withholding claim unions in —
 * `extraTasks` below — since the check node's tasks alone are only
 * its own verify rounds). */
export function allTasks(state: State, nodeId: string): EnvelopeTask[] {
  return state.tasks
    .filter((t) => t.node === nodeId)
    .map((t) => ({
      id: t.id,
      step: t.step,
      status: t.status,
      closed: t.closed,
      pr: t.pr,
      summary: t.summary,
      ...(t.toolRuns !== undefined ? { toolRuns: t.toolRuns } : {}),
      ...(t.testResults !== undefined ? { testResults: t.testResults } : {}),
    }))
    .sort((a, b) => taskNumber(b.id) - taskNumber(a.id));
}

/** The ancestors' decisions this node's claim reads first, leaned: a
 * decision that is also a standing precedent is left out, since
 * `standing` already answers it (F10). `workerRaised`, present only
 * on a blind verify claim (P6-N069), carries the verified node's own
 * worker-raised decisions, already classified by `classifyDecisions`:
 * each is marked withheld here (criterion 4) instead of leaned; every
 * other decision — the owner's, the planner's asks, the ancestors'
 * — is leaned exactly as before (criterion 5). */
function leanDecisions(
  state: State,
  nodeId: string,
  workerRaised?: ReadonlyMap<string, DecisionWithholding>,
): EnvelopeDecision[] {
  return decisionsForTask(state, nodeId)
    .filter((d) => !d.standing)
    .map((d) => {
      const mark = workerRaised?.get(d.id);
      if (mark?.withhold) {
        return withholdDecisionRecord(
          {
            id: d.id,
            node: d.node,
            decided: d.decided,
            source: d.source,
            ...(d.parked !== undefined ? { parked: d.parked } : {}),
            question: d.question,
            options: d.options,
            default: d.default,
            chosen: d.chosen,
            rationale: d.rationale,
            ownerWords: d.ownerWords,
          },
          mark.reason,
        ) as unknown as EnvelopeDecision;
      }
      return {
        id: d.id,
        node: d.node,
        question: cut(d.question, ANCESTOR_QUESTION_CUT),
        chosen: cut(d.chosen!, ANCESTOR_CHOSEN_CUT),
        decided: d.decided,
        source: d.source,
        ...(d.replacedBy ? { replacedBy: d.replacedBy } : {}),
      };
    });
}

function leanStanding(state: State): EnvelopeStanding[] {
  return standingDecisions(state).map((s) => ({
    ...s,
    question: cut(s.question, STANDING_QUESTION_CUT),
    chosen: cut(s.chosen, STANDING_CHOSEN_CUT),
  }));
}

/** Stage 4 of §3: a precedent is still named by `id`; its full text is
 * read with `plan_read` on the node it was decided on, when it was
 * decided on one. */
function standingPointer(state: State, id: string): string {
  const d = state.decisions.find((x) => x.id === id);
  return d?.node
    ? `read in full: plan_read with node ${d.node}`
    : `read in full: ${d?.source ?? "see the state file"}`;
}

/**
 * The envelope for one claim: leaned per §2, then reduced in the §3
 * order only as far as `budgetBytes` — measured over `fixedFields`
 * together with the envelope — still requires. Never reduced: the
 * presence of every standing precedent by identifier, and anything
 * `fixedFields` carries.
 */
export function buildEnvelope(
  state: State,
  nodeId: string,
  fixedFields: Record<string, unknown>,
  budgetBytes: number = ANSWER_BUDGETS.claimEnvelope.bytes,
  outerFields: Record<string, unknown> = {},
  /** A withholding verify claim's own addition (P6-N009, child A1,
   * criteria 6 and 7): the verified node's tasks, unioned in with the
   * check node's own and capped and reduced the same way — never a
   * separate, uncapped field. Empty for every other claim. */
  extraTasks: readonly EnvelopeTask[] = [],
  /** A blind verify claim's own addition (P6-N069, criterion 4): the
   * verified node's own decisions, already classified worker-raised
   * or not. `undefined` for every other claim, and for one off the
   * setting never withholds. */
  workerRaisedDecisions?: ReadonlyMap<string, DecisionWithholding>,
): Envelope {
  const tasksInFull = [...allTasks(state, nodeId), ...extraTasks].sort(
    (a, b) => taskNumber(b.id) - taskNumber(a.id),
  );
  let tasks = tasksInFull.slice(0, MAX_TASKS);
  let tasksOmitted = tasksInFull.length - tasks.length;
  let decisions = leanDecisions(state, nodeId, workerRaisedDecisions);
  let standing = leanStanding(state);
  const shortened: string[] = [];

  const overBudget = (): number =>
    answerBytes({
      ...outerFields,
      ...fixedFields,
      tasks,
      tasksOmitted,
      decisions,
      standing,
      ...(shortened.length ? { shortened } : {}),
    }) - budgetBytes;

  // Each stage runs only while still over budget, and is logged only
  // when it actually shrank the answer — a stage with nothing left to
  // cut (for instance, one task to begin with) is a silent no-op, not
  // a reduction to report.
  const applyStage = (mutate: () => void, message: string): void => {
    if (overBudget() <= 0) return;
    const before = overBudget();
    mutate();
    if (overBudget() < before) shortened.push(message);
  };

  applyStage(() => {
    tasks = tasksInFull.slice(0, 1);
    tasksOmitted = tasksInFull.length - tasks.length;
  }, "the tasks: kept only the most recent; read the rest with plan_read on the node");
  applyStage(() => {
    decisions = decisions.map((d) => ({
      id: d.id,
      node: d.node,
      question: d.question,
      source: d.source,
      ...(d.replacedBy ? { replacedBy: d.replacedBy } : {}),
    }));
  }, "the ancestors' decisions: chosen text and decided date dropped; read them in full with plan_read on the node named");
  applyStage(() => {
    standing = standing.map((s) => ({
      ...s,
      chosen: cut(s.chosen, STANDING_CHOSEN_REDUCED_CUT),
    }));
  }, "the standing decisions: chosen text cut to 120 characters; read one in full with plan_read on its node, or at its source when it names none");
  applyStage(() => {
    standing = standing.map((s) => ({
      ...s,
      chosen: standingPointer(state, s.id),
    }));
  }, "the standing decisions: chosen text replaced by a pointer; read one in full with plan_read on its node");
  const stillOver = overBudget();
  if (stillOver > 0) {
    shortened.push(
      `every stage above is applied; the budget is still exceeded, by ${stillOver} bytes`,
    );
  }

  return {
    tasks,
    tasksOmitted,
    decisions,
    standing,
    ...(shortened.length ? { shortened } : {}),
  };
}
