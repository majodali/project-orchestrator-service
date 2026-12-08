/**
 * Whether the weekly improvement review is due, and the node to
 * propose for it (P5-N101, child 6; plan criterion 12; the
 * specification's refinement 6): due seven days after the last one
 * closed, or at once when an open entry's place stopped a task — the
 * same test `groupImprovementEntries`'s own `reviewDueNow` names,
 * recomputed here directly from the open list rather than trusted
 * from whichever call last saw it, since a review can fall due with
 * no `improvement_group` call in between. Pure, no I/O:
 * `review_due_check` (src/stateTools.ts) reads the state and the
 * `improve` settings and hands this module what it needs, mirroring
 * `groupImprovementEntries`'s own split.
 */

import { entryStoppedATask } from "./improvementGroup.js";
import type { AddInput } from "./loop.js";
import type { Node, State } from "./schema.js";

/** The review node's own title, by which this check recognizes one it,
 * or an earlier call, already proposed under `reviewParent` — the same
 * way `groupImprovementEntries`'s "Repeat cause: …" title does. */
export const REVIEW_NODE_TITLE = "The weekly improvement review";

const DAY_MS = 24 * 3600 * 1000;

export interface ReviewDueInput {
  readonly reviewParent: string | null;
  readonly reviewIntervalDays: number;
}

export interface ReviewDueResult {
  readonly due: boolean;
  /** A review node already under `reviewParent`, open or done most
   * recently: this call proposes no second node while one stands
   * open there. Null when none exists yet, or `reviewParent` is
   * absent. */
  readonly existingOpenNode: string | null;
  readonly reason: string;
}

function isReviewNode(n: Node, reviewParent: string): boolean {
  return n.parent === reviewParent && n.title === REVIEW_NODE_TITLE;
}

/**
 * Whether a review is due, read against `reviewParent`'s own
 * children only — never a node outside it, so renaming `reviewParent`
 * starts the interval over rather than inheriting another node's
 * history, and absent `reviewParent` there is nowhere to find a past
 * review at all, which this reads the same way as never having run
 * one: due from the start. `existingOpenNode` set means
 * `review_due_check` proposes no second node; `due` can still answer
 * true in that case, naming the one already open.
 */
export function reviewDue(
  state: State,
  input: ReviewDueInput,
  now: string,
): ReviewDueResult {
  const siblings =
    input.reviewParent === null
      ? []
      : state.nodes.filter((n) => isReviewNode(n, input.reviewParent!));
  const open = siblings.find((n) => n.done === null);
  if (open) {
    return {
      due: true,
      existingOpenNode: open.id,
      reason: "a review is already open",
    };
  }
  const lastDone = siblings
    .filter((n) => n.done !== null)
    .map((n) => n.done as string)
    .sort()
    .at(-1);
  if (lastDone === undefined) {
    return {
      due: true,
      existingOpenNode: null,
      reason: "no review has ever run",
    };
  }
  const dueAt =
    Date.parse(`${lastDone}T00:00:00Z`) + input.reviewIntervalDays * DAY_MS;
  if (Date.parse(now) >= dueAt) {
    return {
      due: true,
      existingOpenNode: null,
      reason: `${input.reviewIntervalDays} day(s) since the last review closed`,
    };
  }
  const aCauseStoppedATask = (state.improvements ?? []).some((e) =>
    entryStoppedATask(state, e),
  );
  if (aCauseStoppedATask) {
    return {
      due: true,
      existingOpenNode: null,
      reason: "an open entry's place stopped a task",
    };
  }
  return { due: false, existingOpenNode: null, reason: "not due yet" };
}

/**
 * The review node (`REVIEW_NODE_TITLE`) done just before `reviewNodeId`'s
 * own round (P5-N101, child 8; plan criterion 15, "the review
 * before"): the nearest earlier done sibling under the same parent,
 * read off `state.nodes`' own insertion order rather than `done`'s
 * day-granular date, which two reviews closed the same day would
 * collide on. Null when `reviewNodeId` names no node, names a node
 * that is not a review node, or is the first review under its
 * parent.
 */
export function reviewBefore(state: State, reviewNodeId: string): Node | null {
  const target = state.nodes.find((n) => n.id === reviewNodeId);
  if (
    target === undefined ||
    target.parent === null ||
    !isReviewNode(target, target.parent)
  ) {
    return null;
  }
  const parent = target.parent;
  let before: Node | null = null;
  for (const n of state.nodes) {
    if (n.id === target.id) break;
    if (n.done !== null && isReviewNode(n, parent)) before = n;
  }
  return before;
}

/**
 * The improvements accepted under the review before `reviewNodeId`'s
 * own round, and done since (plan criterion 15, "accepted and done
 * since the review before"): every child of that earlier round's own
 * review node that is now done — the two-task shape adds each
 * accepted proposal as such a child. Excludes `kind: "check"`: the
 * earlier round's own verification check node is a done child too,
 * but it is not an accepted improvement. Empty with no review
 * before, so the first review confirms nothing: there is no earlier
 * round's figures to check.
 */
export function acceptedAndDoneSinceReviewBefore(
  state: State,
  reviewNodeId: string,
): Node[] {
  const before = reviewBefore(state, reviewNodeId);
  if (before === null) return [];
  return state.nodes.filter(
    (n) => n.parent === before.id && n.done !== null && n.kind !== "check",
  );
}

/** What `review_due_check` adds under `reviewParent` once `reviewDue`
 * says one is due and none stands open there (the specification's
 * "The children as they are to be entered", child 6, and its own
 * criteria in "What each child adds to its plan criteria"): entered
 * `specified` so `addNode`'s own `nextStep: execute` offers the step
 * at once, no planning step first — the plan and specification
 * already settle what the review does. */
export function reviewNodeInput(
  reviewParent: string,
  session: string | undefined,
): AddInput {
  return {
    parentId: reviewParent,
    title: REVIEW_NODE_TITLE,
    outcome:
      "A review reads the open improvement entries, the project's measures and the whole tree, and puts at most five proposals to the owner.",
    stage: "specified",
    criteria: [
      {
        id: "1",
        text: "Reads every open improvement entry, the project's measures (measures_read) and the whole tree, and proposes at most five improvements, each naming its evidence and the figure it should move, with that figure's value now (plan criterion 13).",
      },
      {
        id: "2",
        text: "The proposals are the asks of this task's first close; the ones the owner accepts are added as nodes under a second task on this same node (the two-task shape P5-N093 uses for its renames).",
      },
      {
        id: "3",
        text: "Every open entry this review read is closed with improvement_close in the same commit as the review's own close, dropping it from the state file; its record stands in the journal (plan criterion 7).",
      },
      {
        id: "4",
        text: "Writes docs/reviews/<date>-improvement-review.md in this project's own repository.",
      },
      {
        id: "5",
        text: "For each improvement accepted and done since the review before (review_confirm_read), records the figure it named then and its value now and whether it moved, whichever way it falls (RU-019); one that moved a measure the right way while reducing a flow's adherence, or the reverse, opens one decision naming both figures, with amending the defined ideal among its options (plan criterion 15).",
      },
    ],
    note: "Added by review_due_check (P5-N101, child 6), the service's own act: no task, as groupImprovementEntries's own repeat-cause node is. See docs/plans/p5-n101-continual-improvement.md, part 4, and docs/specs/p5-n101-continual-improvement.md, child 6, in majodali/project-orchestrator.",
    session,
  };
}
