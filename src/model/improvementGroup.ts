/**
 * Grouping the improvement list by cause, and the node a repeat gets
 * (P5-N101, child 5, criteria 8 and 9). The triager session does the
 * reasoning — which open entries share a root cause, and why — since
 * no model inference runs in this service (CLAUDE.md, Conventions);
 * this module only records what it decided and acts on the rule:
 * D529 applied to everything, one occurrence stays recorded, and a
 * repeat or a task-stopping entry gets exactly one proposed node.
 *
 * `addNode` (./loop.ts) is called directly, bypassing the MCP layer's
 * own task/ownerInstruction authority check (src/stateTools.ts's
 * `authorize`): the service adds this node itself, the same way
 * `merge_rule_check` finishes a node with no task of its own.
 */

import { NotFoundError, type WriteEvent } from "./store.js";
import { addNode } from "./loop.js";
import {
  IMPROVEMENT_CAUSE,
  IMPROVEMENT_CAUSE_REASON_MAX_CHARS,
  type ImprovementEntry,
  type State,
} from "./schema.js";

/** Task statuses that leave a node waiting for the owner rather than
 * moving on its own (docs/process/how-we-work.md, The task loop):
 * "something outside the session stops the work." */
const TASK_STOPPED_STATUSES = new Set(["blocked", "stale", "needs-judgment"]);

/** Whether `entry`'s own place — a task, when it names one — stopped
 * that task (criterion 9's "one entry whose place stopped a task").
 * An entry whose place is a node, a decision, a page or a tool names
 * no task, so it never stops one by this test alone. Exported for
 * `./improvementReview.ts`'s own `reviewDue` (P5-N101, child 6),
 * which recomputes the same test directly from the open list rather
 * than trusting whichever `improvement_group` call last saw it. */
export function entryStoppedATask(
  state: State,
  entry: ImprovementEntry,
): boolean {
  const taskId = entry.place.task;
  if (taskId === undefined) return false;
  const task = state.tasks.find((t) => t.id === taskId);
  return task !== undefined && TASK_STOPPED_STATUSES.has(task.status);
}

export interface ImprovementGroupInput {
  /** The open entries the triager read the same way this hour, at
   * least one. Each must be open and either ungrouped or already
   * under this same cause: `improvement_group` never moves an entry
   * from one cause to another. */
  entryIds: readonly string[];
  cause: string;
  reason: string;
  /** The node a qualifying cause's entries are proposed under
   * (`improve.causeParent`); null when the project has not set one,
   * in which case no node is proposed and the answer says so. */
  causeParent: string | null;
  session: string;
  /** The node's `added` field (lead time, D605) when this call proposes one. */
  addedAt: string;
}

export interface ImprovementGroupResult {
  cause: string;
  reason: string;
  /** Every open entry now sharing this cause, old and new. */
  entries: readonly string[];
  /** The one node this cause's entries name, or null below the
   * threshold, or when `causeParent` is absent. */
  node: string | null;
  /** True only when this call minted that node. */
  nodeCreated: boolean;
  /** True when `causeParent` was needed but absent: nothing was
   * refused, but no node could be proposed. */
  causeParentMissing: boolean;
  /** True when one of this cause's entries stopped a task: the
   * caller makes a review due at once (the specification's "What
   * each child adds to its plan criteria", child 5). */
  reviewDueNow: boolean;
}

/**
 * Groups `input.entryIds` under one cause and, once that cause has
 * two or more open entries or one whose place stopped a task,
 * proposes exactly one node for it — `identified`, `start: approve`,
 * under `causeParent` — or reuses the node an earlier call already
 * proposed. Refuses naming the entry when one is not open, or is
 * already grouped under a different cause. No open task is needed:
 * declared as `improvement_add` is, the service's own act on its own
 * list, never a session's work on a node.
 */
export function groupImprovementEntries(
  state: State,
  input: ImprovementGroupInput,
): { result: ImprovementGroupResult; event: WriteEvent } {
  if (!IMPROVEMENT_CAUSE.test(input.cause)) {
    throw new NotFoundError(
      `cause must be a slug, lowercase and hyphenated: ${input.cause}`,
    );
  }
  if (input.reason.length > IMPROVEMENT_CAUSE_REASON_MAX_CHARS) {
    throw new NotFoundError(
      `reason is ${input.reason.length} characters, over the ${IMPROVEMENT_CAUSE_REASON_MAX_CHARS}-character bound for one line`,
    );
  }
  if (input.entryIds.length === 0) {
    throw new NotFoundError("improvement_group needs at least one entry");
  }
  const open = state.improvements ?? [];
  const named: ImprovementEntry[] = [];
  for (const id of input.entryIds) {
    const entry = open.find((e) => e.id === id);
    if (!entry) throw new NotFoundError(`no open improvement entry ${id}`);
    if (entry.cause !== undefined && entry.cause !== input.cause) {
      throw new NotFoundError(
        `${id} is already grouped under cause "${entry.cause}", not "${input.cause}"`,
      );
    }
    named.push(entry);
  }

  for (const entry of named) {
    entry.cause = input.cause;
    entry.causeReason = input.reason;
  }

  const sharing = open.filter((e) => e.cause === input.cause);
  const reviewDueNow = sharing.some((e) => entryStoppedATask(state, e));
  const existingNode = sharing.find((e) => e.node !== undefined)?.node ?? null;

  let nodeId: string | null = existingNode;
  let nodeCreated = false;
  let causeParentMissing = false;
  if (existingNode === null && (sharing.length >= 2 || reviewDueNow)) {
    if (input.causeParent === null) {
      causeParentMissing = true;
    } else {
      const added = addNode(
        state,
        {
          parentId: input.causeParent,
          title: `Repeat cause: ${input.cause}`,
          outcome: input.reason,
          stage: "identified",
          start: "approve",
          session: input.session,
          note:
            `Proposed by the triager (improvement_group) from ` +
            `${sharing.length} entr${sharing.length === 1 ? "y" : "ies"} ` +
            `under cause "${input.cause}": ${input.reason} ` +
            `(entries: ${sharing.map((e) => e.id).join(", ")}).`,
        },
        input.addedAt,
      );
      nodeId = added.node.id;
      nodeCreated = true;
    }
  }
  if (nodeId !== null) {
    for (const entry of sharing) entry.node = nodeId;
  }

  const result: ImprovementGroupResult = {
    cause: input.cause,
    reason: input.reason,
    entries: sharing.map((e) => e.id),
    node: nodeId,
    nodeCreated,
    causeParentMissing,
    reviewDueNow,
  };
  return {
    result,
    event: {
      task: null,
      node: nodeId,
      session: input.session,
      note:
        `improvement_group ${input.cause}: ${sharing.length} entr` +
        `${sharing.length === 1 ? "y" : "ies"}` +
        `${nodeId ? `, node ${nodeId}${nodeCreated ? " (new)" : ""}` : ""}`,
    },
  };
}
