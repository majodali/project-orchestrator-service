/**
 * The mutations of the state file that more than one surface applies
 * (the rebuild plan, milestone 4): the MCP tools (src/stateTools.ts)
 * and the web view's forms (src/view/actions.ts) change a node or
 * close a decision the same way, through the store. Each function
 * edits the state it is given in place and returns the journal
 * event's fields; a mutation that names nothing throws `NotFoundError`.
 */

import { applyDocsOnMerge, enterVerifying, removeNode } from "./loop.js";
import { NotFoundError, type WriteEvent } from "./store.js";
import type { Decision, Hold, Node, Stage, State } from "./schema.js";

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
  note?: string | null;
  /** The full list of nodes this one waits for. */
  after?: string[];
  /** The node's documents, changed now: each a path or null. The file
   * must already be at the path on the default branch. */
  docs?: { plan?: string | null; spec?: string | null };
  /** The path a document will have once the pull request of `task`
   * merges. The node's path is cleared now, so that the pull request
   * may move the file; the new path is set when the task's node is
   * done. Needs `task`, an open execute task. */
  docsOnMerge?: { plan?: string; spec?: string };
  /** The open task the write is part of, when there is one. */
  task?: string;
  session?: string;
}

export interface NodeUpdateResult {
  event: WriteEvent;
  /** One phrase per field changed, for the caller's result. */
  changes: string[];
}

/** Applies a `node_update`: the fields given that differ, and `done`
 * kept in step with the stage. */
export function updateNode(
  state: State,
  input: NodeUpdateInput,
  today: string,
): NodeUpdateResult {
  const n = state.nodes.find((x) => x.id === input.nodeId);
  if (!n) throw new NotFoundError(`no node ${input.nodeId}`);
  const changes: string[] = [];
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
    n.stage = input.stage;
    if (input.stage === "done" && n.done === null) n.done = today;
    if (input.stage !== "done") n.done = null;
    if (input.stage === "done" && n.hold !== null && input.hold === undefined) {
      // A done node carries no hold: the acceptance lifts it.
      n.hold = null;
      changes.push("hold lifted");
    }
    if (input.stage === "done") {
      // Its pull requests are merged: documents they moved take
      // their new paths.
      for (const moved of applyDocsOnMerge(state, n.id)) changes.push(moved);
    }
    if (input.stage === "done") {
      // The owner's acceptance closes the verification with the node.
      for (const c of state.nodes) {
        if (c.parent === n.id && c.kind === "check" && c.stage !== "done") {
          c.stage = "done";
          c.done = today;
          c.hold = null;
          changes.push(`${c.id} done`);
        }
      }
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
  if (input.note !== undefined) {
    changes.push("note");
    n.note = input.note;
  }
  if (input.after !== undefined) {
    changes.push(`after ${input.after.join(", ") || "nothing"}`);
    n.after = input.after;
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
}

export interface DecisionCloseResult {
  event: WriteEvent;
  decision: Decision;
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
  if (old) old.replacedBy = d.id;
  return {
    decision: d,
    event: {
      task: null,
      node: d.node,
      session: input.session ?? null,
      note: `decision_close ${d.id}: ${input.chosen}`,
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
 * waits on the owner, lift a hold, accept a node under review. */
export function nodeActions(node: Node): NodeAction[] {
  const out: NodeAction[] = [];
  if (node.stage === "done" || node.stage === "parked") return out;
  if (node.start === "approve") out.push("approve-start");
  // A failed verification is not the owner's to lift: the hold on
  // the check node is what offers the rework, and lifting it withdrew
  // that offer (2026-11-16, P4-N033). The owner who wants to overrule
  // it accepts the review on the node itself.
  const failedCheck = node.kind === "check" && node.hold?.kind === "blocked";
  if (node.hold !== null && !failedCheck) out.push("lift-hold");
  if (node.stage === "verifying") out.push("accept-review");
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
      return { nodeId, reason, start: "auto", session };
    case "lift-hold":
      return { nodeId, reason, hold: null, session };
    case "accept-review":
      return { nodeId, reason, stage: "done", session };
  }
}
