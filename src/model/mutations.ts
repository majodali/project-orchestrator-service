/**
 * The mutations of the state file that more than one surface applies
 * (the rebuild plan, milestone 4): the MCP tools (src/stateTools.ts)
 * and the web view's forms (src/view/actions.ts) change a node or
 * close a decision the same way, through the store. Each function
 * edits the state it is given in place and returns the journal
 * event's fields; a mutation that names nothing throws `NotFoundError`.
 */

import {
  assertAcceptanceCheckDisjoint,
  assertFenceAssignable,
} from "./fences.js";
import {
  budgetedNeighbor,
  completeNode,
  deferredCauses,
  deferredReason,
  effectiveMergeRule,
  enterVerifying,
  openParkedDecisions,
  removeNode,
  type MergeRule,
} from "./loop.js";
import {
  NotFoundError,
  type WriteEvent,
  type WriteEventKind,
} from "./store.js";
import type {
  AcceptanceCheck,
  Decision,
  Hold,
  LevelInput,
  Node,
  Stage,
  State,
  Task,
  Tools,
} from "./schema.js";

export interface NodeUpdateInput {
  nodeId: string;
  /** Why, in one sentence; goes in the journal. */
  reason: string;
  stage?: Stage;
  /** A hold to set, or null to lift it. */
  hold?: Hold | null;
  start?: Node["start"];
  /** Which step a `specified` node offers next, `execute` or `break
   * down` (P2-N071). Not part of the node's scope. */
  nextStep?: Node["nextStep"];
  outcome?: string;
  title?: string;
  /** The repository the node's work is claimed from, `owner/name`, or
   * null for the project's coordinating repository (P2-N065). */
  repository?: string | null;
  /** The fence this node's work is checked against, by name, or null
   * to clear it (P6-N005, child A2). Counts as the node's scope.
   * Refused, naming the task, while an open execute task stands on
   * this node: the fence is not the worker's to widen. */
  fence?: string | null;
  /** The node's acceptance check, by paths and a command, or null to
   * clear it (P6-N006, child A1). Counts as the node's scope. Refused,
   * naming the task, while an open `execute` or `verify` task stands
   * on this node: the oracle is not the worker's or the reviewer's to
   * edit. Refused, naming the path and the fence entry, unless every
   * path is provably disjoint from the node's fence. */
  acceptanceCheck?: AcceptanceCheck | null;
  /** The node's criteria, by id and text, or null to clear them
   * (docs/specs/p5-n092-criterion-status.md, The field). Counts as
   * the node's scope, like `fence` and `acceptanceCheck`. */
  criteria?: Node["criteria"] | null;
  /** The node's complexity, by level and basis (P5-N121, criterion
   * 4): `at` and `by` are the write's own. Under a task, refused
   * while the node's stage is past `specified`, naming the stage; the
   * owner's own write (no task) is never refused (D662). */
  complexity?: LevelInput;
  /** The node's delivered value, by level and basis (P5-N121,
   * criterion 5): `at` is the write's own, `by` always `"owner"`.
   * Refused under a task, naming who may write it, and refused
   * unless the node's stage is `verifying` or `done`. */
  value?: LevelInput;
  /** The node's questions, by string, or null to clear them (P6-N009,
   * child A2). Counts as the node's scope. Refused, naming the task,
   * while an open `execute` or `verify` task stands on this node: the
   * questions are no more the worker's or the reviewer's to edit than
   * the oracle is. */
  questions?: Node["questions"] | null;
  /** The node's custom tools, by the three points, or null to clear
   * them (P6-N007, child A1). Counts as the node's scope. Refused,
   * naming the task, while an open `execute` or `verify` task stands
   * on this node: the tool a node is judged by is neither the
   * worker's nor the reviewer's to change. */
  tools?: Tools | null;
  note?: string | null;
  /** The full list of nodes this one waits for. */
  after?: string[];
  /** The run's stop condition, or `null` to clear it (docs/process/
   * runs.md): refused with a budgeted ancestor or descendant, naming
   * it; not part of the node's scope (P6-N010, criterion 6). */
  budget?: Node["budget"] | null;
  /** The node's documents, changed now: each a path or null. The file
   * must already be at the path on the default branch. */
  docs?: { plan?: string | null; spec?: string | null };
  /** Raises or clears the node's own merge rule, past the project's
   * setting (D433, D440): `owner-approves` under an open task, the
   * owner's instruction, or the view; `on-green` or `null` (clearing)
   * only the owner's instruction or the view — a session under a
   * task may only raise the bar. Not part of the node's scope. */
  mergeRule?: Node["mergeRule"] | null;
  /** The `execute` step's own estimate, in whole minutes, or null to
   * clear it (P2-N271, specification §3): advisory, like `budget` and
   * `mergeRule`, so not part of the node's scope. Set under an open
   * task or the owner's instruction; the later value always stands. */
  estimateMinutes?: number | null;
  /** The path a document will have once the pull request of `task`
   * merges. The node's path is cleared now, so that the pull request
   * may move the file; the new path is set when the task's node is
   * done. Needs `task`, an open execute task. */
  docsOnMerge?: { plan?: string; spec?: string };
  /** The open task the write is part of, when there is one. */
  task?: string;
  /** Only when the owner dictated this exact change in conversation
   * (D433, D440; the same authority `authorize` already requires for
   * a write with no task): lets this call raise or clear `mergeRule`
   * past a task's own limit, and move the node straight to `done` —
   * merging its pull requests and climbing — while its merge rule is
   * `owner-approves` (P6-N008, criterion 6). */
  ownerInstruction?: string;
  session?: string;
  /** The owner's own action this write is, set by the view's node-action
   * route alone (P6-N011, criterion 1). */
  kind?: WriteEventKind;
}

export interface NodeUpdateResult {
  event: WriteEvent;
  /** One phrase per field changed, for the caller's result. */
  changes: string[];
}

/** The open `execute` task on `nodeId`, or the open `verify` task on
 * its check child — found by parentage, since a `verify` task runs on
 * the check node, never the node itself (the rebuild plan, "The
 * check node"): what an `acceptanceCheck` or `tools` write is refused
 * for while it stands, the oracle and the tool a node is judged by
 * being neither the worker's nor the reviewer's to change. */
function openExecuteOrVerifyTask(
  state: State,
  nodeId: string,
): Task | undefined {
  return state.tasks.find((t) => {
    if (t.status !== "open") return false;
    if (t.step === "execute") return t.node === nodeId;
    if (t.step === "verify") {
      const checkNode = state.nodes.find((c) => c.id === t.node);
      return checkNode?.parent === nodeId;
    }
    return false;
  });
}

/** Applies a `node_update`: the fields given that differ, and `done`
 * kept in step with the stage. */
export function updateNode(
  state: State,
  input: NodeUpdateInput,
  today: string,
  timestamp: string,
  setting?: MergeRule,
): NodeUpdateResult {
  const n = state.nodes.find((x) => x.id === input.nodeId);
  if (!n) throw new NotFoundError(`no node ${input.nodeId}`);
  const changes: string[] = [];
  if (input.stage === "done") {
    const parked = openParkedDecisions(state, n.id);
    if (parked.length > 0) {
      throw new NotFoundError(
        `refused: ${parked.map((d) => d.id).join(", ")} ${parked.length > 1 ? "are" : "is"} parked and open on ${n.id}; it cannot become done while they stand. Nothing was committed.`,
      );
    }
    // An owner-approves merge rule defers the done move the same way
    // (P6-N008, criterion 6): a task alone is refused, naming the
    // rule; the owner's instruction or the view does the whole move
    // (merges, climbs) below, through `completeNode`.
    if (effectiveMergeRule(n, setting) === "owner-approves" && input.task) {
      throw new NotFoundError(
        `refused: ${n.id}'s merge rule is owner-approves; node_update cannot move it to done under a task alone. Nothing was committed. The owner's instruction, the view's accept, or a noticed hand merge finishes it.`,
      );
    }
  }
  if (
    input.hold === null &&
    n.kind === "check" &&
    n.hold?.kind === "gated" &&
    n.parent !== null
  ) {
    const parent = state.nodes.find((x) => x.id === n.parent);
    const causes = parent ? deferredCauses(state, parent, setting) : [];
    if (causes.length > 0) {
      throw new NotFoundError(
        `refused: ${n.id} is held gated by ${deferredReason(causes)}; the hold lifts itself once it closes. Nothing was committed.`,
      );
    }
  }
  if (input.stage !== undefined && input.stage !== n.stage) {
    changes.push(`stage ${n.stage} -> ${input.stage}`);
    const openChecks = state.nodes.filter(
      (c) => c.parent === n.id && c.kind === "check" && c.stage !== "done",
    );
    if (
      n.stage === "verifying" &&
      input.stage !== "done" &&
      input.stage !== "verifying"
    ) {
      // Leaving verifying another way than done: a check node that
      // never ran goes with it, one that ran is parked.
      for (const c of openChecks) {
        if (state.tasks.some((t) => t.node === c.id)) {
          c.stage = "parked";
          c.hold = null;
          changes.push(`${c.id} parked`);
        } else {
          removeNode(state, {
            nodeId: c.id,
            reason: "its node left verifying",
          });
          changes.push(`${c.id} removed`);
        }
      }
    }
    if (input.stage === "verifying" && openChecks.length === 0) {
      // Verification runs on a check node (invariant 11).
      const check = enterVerifying(state, n);
      changes.push(`check node ${check.id}`);
    }
    if (input.stage === "done") {
      if (n.hold !== null && input.hold === undefined) {
        // A done node carries no hold: the acceptance lifts it.
        n.hold = null;
        changes.push("hold lifted");
      }
      // One function for all three finishing paths (F3): marks the
      // check node and the node done with the date, applies documents
      // their pull requests moved, and climbs.
      changes.push(...completeNode(state, n, today));
    } else {
      n.stage = input.stage;
      n.done = null;
    }
  }
  if (
    input.hold !== undefined &&
    JSON.stringify(input.hold) !== JSON.stringify(n.hold)
  ) {
    changes.push(
      input.hold
        ? `hold ${input.hold.kind}: ${input.hold.reason}`
        : "hold lifted",
    );
    n.hold = input.hold;
  }
  if (input.start !== undefined && input.start !== n.start) {
    changes.push(`start ${input.start}`);
    n.start = input.start;
  }
  if (input.nextStep !== undefined && input.nextStep !== n.nextStep) {
    changes.push(`nextStep ${input.nextStep}`);
    n.nextStep = input.nextStep;
  }
  if (input.outcome !== undefined) {
    changes.push("outcome");
    n.outcome = input.outcome;
  }
  if (input.title !== undefined) {
    changes.push(`title "${input.title}"`);
    n.title = input.title;
  }
  if (input.repository !== undefined && input.repository !== n.repository) {
    changes.push(`repository ${input.repository ?? "none"}`);
    n.repository = input.repository;
  }
  if (input.fence !== undefined && input.fence !== (n.fence ?? null)) {
    const openExecute = state.tasks.find(
      (t) => t.node === n.id && t.status === "open" && t.step === "execute",
    );
    if (openExecute) {
      throw new NotFoundError(
        `refused: ${openExecute.id} is an open execute task on ${n.id}; its fence is not the worker's to widen. Nothing was committed.`,
      );
    }
    assertFenceAssignable(state, input.fence);
    changes.push(`fence ${input.fence ?? "none"}`);
    n.fence = input.fence;
  }
  if (
    input.acceptanceCheck !== undefined &&
    JSON.stringify(input.acceptanceCheck) !==
      JSON.stringify(n.acceptanceCheck ?? null)
  ) {
    const openTask = openExecuteOrVerifyTask(state, n.id);
    if (openTask) {
      throw new NotFoundError(
        `refused: ${openTask.id} is an open ${openTask.step} task on ${n.id}; its acceptance check is not the worker's or the reviewer's to edit. Nothing was committed.`,
      );
    }
    changes.push(`acceptanceCheck ${input.acceptanceCheck ? "set" : "none"}`);
    n.acceptanceCheck = input.acceptanceCheck;
  }
  if (input.fence !== undefined || input.acceptanceCheck !== undefined) {
    assertAcceptanceCheckDisjoint(state, n);
  }
  if (input.criteria !== undefined) {
    if (input.criteria !== null) {
      changes.push(`criteria ${input.criteria.length} item(s)`);
      n.criteria = input.criteria;
    } else if (n.criteria !== undefined) {
      changes.push("criteria cleared");
      n.criteria = undefined;
    }
  }
  if (input.complexity !== undefined) {
    // Frozen once the node leaves specified, for a write under a
    // task; the owner's own write (no task) always lands (D662 on
    // P5-N121).
    if (
      input.task !== undefined &&
      n.stage !== "identified" &&
      n.stage !== "planned" &&
      n.stage !== "specified"
    ) {
      throw new NotFoundError(
        `refused: ${n.id} is ${n.stage}; complexity is frozen once a node leaves identified, planned or specified for a write under a task. Nothing was committed.`,
      );
    }
    changes.push(
      `complexity ${input.complexity.level} (${input.complexity.basis})`,
    );
    n.complexity = {
      level: input.complexity.level,
      basis: input.complexity.basis,
      at: timestamp,
      by: input.task ?? "owner",
    };
  }
  if (input.value !== undefined) {
    if (input.task !== undefined) {
      throw new NotFoundError(
        `refused: value may be written only by the owner — the view's control, or node_update with ownerInstruction — not under ${input.task}. Nothing was committed.`,
      );
    }
    if (n.stage !== "verifying" && n.stage !== "done") {
      throw new NotFoundError(
        `refused: ${n.id} is ${n.stage}; value may be written only while verifying or done. Nothing was committed.`,
      );
    }
    changes.push(`value ${input.value.level} (${input.value.basis})`);
    n.value = {
      level: input.value.level,
      basis: input.value.basis,
      at: timestamp,
      by: "owner",
    };
  }
  if (
    input.questions !== undefined &&
    JSON.stringify(input.questions ?? null) !==
      JSON.stringify(n.questions ?? null)
  ) {
    const openTask = openExecuteOrVerifyTask(state, n.id);
    if (openTask) {
      throw new NotFoundError(
        `refused: ${openTask.id} is an open ${openTask.step} task on ${n.id}; its questions are not the worker's or the reviewer's to edit. Nothing was committed.`,
      );
    }
    changes.push(
      input.questions
        ? `questions ${input.questions.length} item(s)`
        : "questions cleared",
    );
    n.questions = input.questions === null ? undefined : input.questions;
  }
  if (
    input.tools !== undefined &&
    JSON.stringify(input.tools) !== JSON.stringify(n.tools ?? null)
  ) {
    const openTask = openExecuteOrVerifyTask(state, n.id);
    if (openTask) {
      throw new NotFoundError(
        `refused: ${openTask.id} is an open ${openTask.step} task on ${n.id}; its tools are not the worker's or the reviewer's to change. Nothing was committed.`,
      );
    }
    changes.push(`tools ${input.tools ? "set" : "none"}`);
    n.tools = input.tools;
  }
  if (input.note !== undefined) {
    changes.push("note");
    n.note = input.note;
  }
  if (input.after !== undefined) {
    changes.push(`after ${input.after.join(", ") || "nothing"}`);
    n.after = input.after;
  }
  if (input.budget !== undefined) {
    if (input.budget !== null) {
      const neighbor = budgetedNeighbor(state, n.id);
      if (neighbor) {
        throw new NotFoundError(
          `refused: ${neighbor.id} already carries a budget; no node nests under another's run. Nothing was committed.`,
        );
      }
      changes.push(
        `budget ${input.budget.pullRequests ?? "no"} pull request(s), until ${input.budget.until ?? "no date"}`,
      );
      n.budget = input.budget;
    } else if (n.budget !== undefined) {
      changes.push("budget cleared");
      n.budget = undefined;
    }
  }
  if (input.mergeRule !== undefined) {
    // A session under a task may only raise the bar (D433): setting
    // owner-approves is always allowed; setting on-green, or clearing
    // the field, needs the owner's instruction or the view (no task).
    if (input.mergeRule !== "owner-approves" && input.task !== undefined) {
      throw new NotFoundError(
        `refused: ${n.id}'s merge rule may only be raised under a task; lowering it needs the owner's instruction or the view. The effective rule stands: ${effectiveMergeRule(n, setting)}. Nothing was committed.`,
      );
    }
    changes.push(`mergeRule ${input.mergeRule ?? "cleared"}`);
    n.mergeRule = input.mergeRule === null ? undefined : input.mergeRule;
  }
  if (input.estimateMinutes !== undefined) {
    changes.push(`estimateMinutes ${input.estimateMinutes ?? "cleared"}`);
    n.estimateMinutes =
      input.estimateMinutes === null ? undefined : input.estimateMinutes;
  }
  for (const kind of ["plan", "spec"] as const) {
    const path = input.docs?.[kind];
    if (path !== undefined && path !== n.docs[kind]) {
      changes.push(`${kind} ${path ?? "none"}`);
      n.docs[kind] = path;
    }
  }
  if (input.docsOnMerge !== undefined) {
    const task = state.tasks.find((t) => t.id === input.task);
    if (!task || task.status !== "open" || task.step !== "execute") {
      throw new NotFoundError(
        "docsOnMerge needs `task`, an open execute task: its pull request is the one that moves the file",
      );
    }
    const entry: { node: string; plan?: string; spec?: string } = {
      node: n.id,
    };
    for (const kind of ["plan", "spec"] as const) {
      const path = input.docsOnMerge[kind];
      if (path === undefined) continue;
      entry[kind] = path;
      n.docs[kind] = null;
      changes.push(`${kind} cleared, ${path} when ${task.id}'s node is done`);
    }
    if (entry.plan !== undefined || entry.spec !== undefined) {
      task.docsOnMerge = [...(task.docsOnMerge ?? []), entry];
    }
  }
  if (changes.length === 0)
    throw new NotFoundError("nothing to change: no field given differs");
  return {
    changes,
    event: {
      task: null,
      node: n.id,
      session: input.session ?? null,
      note: `node_update ${n.id}: ${changes.join("; ")}. ${input.reason}`,
      kind: input.kind,
    },
  };
}

export interface DecisionCloseInput {
  decisionId: string;
  chosen: string;
  rationale?: string;
  /** True when the answer is a precedent. */
  standing?: boolean;
  session?: string;
  /** Who closed the decision, for the record: `"view"` for a close
   * made in the view, or the closing session's string; null when
   * neither is given. Recorded as `answeredBy` (P5-N008). */
  answeredBy: string | null;
  /** The owner's words, verbatim, only when the close rests on them
   * (`ownerInstruction`, the same authority that lets a session close
   * a decision without a task). Recorded as `ownerWords`, null
   * otherwise (P5-N008). */
  ownerInstruction?: string;
  /** Set by the view's decision route alone (P6-N011, criterion 1). */
  kind?: WriteEventKind;
  /** The standing decision this close cites in place of `task` or
   * `ownerInstruction` (`approvedBy`, P2-N300), already checked by the
   * caller (`src/model/standingCloses.ts`'s `checkApprovedByClose`).
   * Recorded as `approvedBy`, null otherwise. */
  approvedBy?: string;
}

export interface DecisionCloseResult {
  event: WriteEvent;
  decision: Decision;
  /** What moved by the deferred finish (P6-N010, criterion 4), when
   * closing this decision was the node's last open parked one. */
  moved: string[];
}

/** Applies a `decision_close`: the answer, today's date, the
 * rationale and standing flag when given, and who answered
 * (`answeredBy`) with the owner's own words when the close rests on
 * them (`ownerWords`, from `ownerInstruction`). When this decision
 * carries `replaces` (set at `decision_open`, P2-N129), the decision
 * it names is marked `replacedBy` this one's identifier now, since
 * only a closed decision has an answer to supersede; neither
 * decision's own fields beyond that are touched. Two decisions can be
 * opened against the same old one before either closes (`decision_open`
 * only refuses against the state at its own open); this close is then
 * refused the same way `decision_open` refuses, naming the one that
 * already governs, so the second close fails cleanly instead of
 * leaving the old decision's `replacedBy` pointing at two decisions at
 * once. */
export function closeDecision(
  state: State,
  input: DecisionCloseInput,
  today: string,
  setting?: MergeRule,
): DecisionCloseResult {
  const d = state.decisions.find((x) => x.id === input.decisionId);
  if (!d) throw new NotFoundError(`no decision ${input.decisionId}`);
  if (d.chosen !== null)
    throw new NotFoundError(`decision ${input.decisionId} is already closed`);
  let old: Decision | undefined;
  if (d.replaces) {
    old = state.decisions.find((x) => x.id === d.replaces);
    if (old?.replacedBy && old.replacedBy !== d.id) {
      throw new NotFoundError(
        `refused: ${d.replaces} is already replaced by ${old.replacedBy}, which governs`,
      );
    }
  }
  d.chosen = input.chosen;
  d.decided = today;
  if (input.rationale !== undefined) d.rationale = input.rationale;
  if (input.standing !== undefined) d.standing = input.standing;
  d.answeredBy = input.answeredBy;
  d.ownerWords = input.ownerInstruction ?? null;
  d.approvedBy = input.approvedBy ?? null;
  if (old) old.replacedBy = d.id;
  // Closing the last parked decision on a verifying node finishes the
  // deferred close `mergesAtClose`/`closeOut` held open at `verify`
  // (P6-N008, criterion 9; P6-N010, criterion 4) — but only once
  // `deferredCauses` is empty: an owner-approves merge rule on the
  // same node still defers it, so the last parked decision closing
  // finishes nothing while the rule stands (F4). The merge itself
  // runs as the caller's `write` step, against the same condition
  // this checks.
  const moved: string[] = [];
  if (d.parked === true && d.node !== null) {
    const node = state.nodes.find((x) => x.id === d.node);
    if (
      node &&
      node.stage === "verifying" &&
      deferredCauses(state, node, setting).length === 0
    ) {
      const check = state.nodes.find(
        (c) =>
          c.parent === node.id &&
          c.kind === "check" &&
          c.hold?.kind === "gated",
      );
      if (check) {
        check.hold = null;
        moved.push(...completeNode(state, node, today));
      }
    }
  }
  return {
    decision: d,
    moved,
    event: {
      task: null,
      node: d.node,
      session: input.session ?? null,
      note: `decision_close ${d.id}: ${input.chosen}${moved.length > 0 ? ` (${moved.join("; ")})` : ""}`,
      kind: input.kind,
    },
  };
}

/**
 * The decisions a session opening a task on `nodeId` reads first (the
 * rebuild plan, milestone 4): the closed decisions on the node and on
 * each of its ancestors, nearest first. The standing decisions, which
 * hold project-wide wherever they arose, come from
 * `standingDecisions`.
 */
export function decisionsForTask(state: State, nodeId: string): Decision[] {
  const byId = new Map(state.nodes.map((n) => [n.id, n]));
  const chain: string[] = [];
  let current = byId.get(nodeId);
  while (current) {
    chain.push(current.id);
    current = current.parent === null ? undefined : byId.get(current.parent);
  }
  const out: Decision[] = [];
  for (const id of chain) {
    out.push(
      ...state.decisions.filter((d) => d.node === id && d.chosen !== null),
    );
  }
  return out;
}

export interface StandingDecision {
  id: string;
  question: string;
  chosen: string;
  source: string | null;
}

/** Every standing decision, compact: a precedent decides the same
 * question again without asking, on whichever node it arose. A
 * standing decision that has itself been replaced (P2-N129) is no
 * longer handed to a task this way; its replacement is, once it is
 * closed, if it too is standing. The rationale stays in the state
 * file. */
export function standingDecisions(state: State): StandingDecision[] {
  return state.decisions
    .filter((d) => d.standing && d.chosen !== null && !d.replacedBy)
    .map((d) => ({
      id: d.id,
      question: d.question,
      chosen: d.chosen!,
      source: d.source,
    }));
}

/** The one-click lifecycle actions the view offers a node (the rebuild
 * plan, milestone 4), each a `node_update`. */
export const NODE_ACTIONS = [
  "approve-start",
  "lift-hold",
  "accept-review",
] as const;
export type NodeAction = (typeof NODE_ACTIONS)[number];

export const NODE_ACTION_LABELS: Readonly<Record<NodeAction, string>> = {
  "approve-start": "Approve the start",
  "lift-hold": "Lift the hold",
  "accept-review": "Accept the review: done",
};

/** The actions open on a node as it stands: approve a start that
 * waits on the owner, lift a hold, accept a node under review. A
 * parked decision open on `node` (or, for a check node, on its
 * parent) withdraws `accept-review` and the `lift-hold` of the check
 * node's own gated hold: both wait for the last one to close, which
 * lifts the hold and finishes the node itself (P6-N010, criterion 5).
 * `state` is optional only so a caller with no decisions to hand — none
 * today — need not change; every real caller passes it. `setting` is
 * the project's own merge rule, resolved by the caller: without it, a
 * check node held gated only by the project's setting — not the node's
 * own `mergeRule` — reads as not deferred, and its `lift-hold` would be
 * wrongly offered (P6-N008, criterion 6). */
export function nodeActions(
  node: Node,
  state?: State,
  setting?: MergeRule,
): NodeAction[] {
  const out: NodeAction[] = [];
  if (node.stage === "done" || node.stage === "parked") return out;
  if (node.start === "approve") out.push("approve-start");
  // A failed verification is not the owner's to lift: the hold on
  // the check node is what offers the rework, and lifting it withdrew
  // that offer (2026-11-16, P4-N033). The owner who wants to overrule
  // it accepts the review on the node itself.
  const failedCheck = node.kind === "check" && node.hold?.kind === "blocked";
  // A check node held gated by a parked decision or an owner-approves
  // merge rule lifts itself once every deferring cause clears
  // (P6-N008, criterion 6; P6-N010, criterion 5): the view offers no
  // lift of it.
  const deferredCheck =
    state !== undefined &&
    node.kind === "check" &&
    node.hold?.kind === "gated" &&
    node.parent !== null &&
    deferredCauses(
      state,
      state.nodes.find((n) => n.id === node.parent)!,
      setting,
    ).length > 0;
  if (node.hold !== null && !failedCheck && !deferredCheck)
    out.push("lift-hold");
  if (node.stage === "verifying") {
    const parked =
      state !== undefined && openParkedDecisions(state, node.id).length > 0;
    if (!parked) out.push("accept-review");
  }
  return out;
}

/** The `node_update` an action is. */
export function nodeActionInput(
  nodeId: string,
  action: NodeAction,
  note: string,
  session: string,
): NodeUpdateInput {
  const reason = note || NODE_ACTION_LABELS[action];
  switch (action) {
    case "approve-start":
      return { nodeId, reason, start: "auto", session, kind: action };
    case "lift-hold":
      return { nodeId, reason, hold: null, session, kind: action };
    case "accept-review":
      return { nodeId, reason, stage: "done", session, kind: action };
  }
}
