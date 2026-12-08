/**
 * The tree served as data (node P5-N020, X3 of the specification of
 * P5-N003, "One page, and the calls it makes" and "Terms
 * introduced"): the skeleton — each node's id, title, stage, kind,
 * parent, start, hold kind, its status and the count beneath it per
 * status — the answer of `GET /view/<owner>/<repo>/api/tree`
 * (./routes.ts). "The tree without its prose": no outcome, no note,
 * no decision text and no hold reason, which the node panel already
 * carries (P5-N017, X1) and a background refresh does not need.
 *
 * The counts and the classification are computed exactly as
 * `renderTreePage` (./treePage.ts) computes them for the
 * server-rendered tree, over the same hidden-check-filtered state, so
 * a script patching rows from this answer agrees with a full reload.
 */

import {
  classifyAll,
  nodesById,
  openTaskByNode,
  recentlyFinished,
  recentlyFinishedKind,
  shownNodes,
  verificationStatusOf,
  type NodeClass,
  type QuasiKind,
  type VerificationStatus,
} from "../model/check.js";
import type { Hold, Node, State } from "../model/schema.js";
import {
  countBelow,
  ownBelow,
  openDecisionsByNode,
  type Below,
} from "./treePage.js";

export interface SkeletonNode {
  id: string;
  title: string;
  stage: Node["stage"];
  kind: Node["kind"];
  parent: string | null;
  start: Node["start"];
  holdKind: Hold["kind"] | null;
  status: NodeClass;
  quasiKind: QuasiKind | null;
  /** Where this node's verification stands (node P5-N100, criterion
   * 1), read against the full state, since a check child offering
   * `verify` with no task open yet ("waiting for a reviewer") is
   * exactly the case this tree's own `shown` filter hides. */
  verifyStatus: VerificationStatus | null;
  /** This node's own counts, itself only (treePage.ts's `ownBelow`). */
  own: Below;
  /** Counts over this node's subtree, itself included
   * (treePage.ts's `countBelow`). */
  below: Below;
}

export interface Skeleton {
  sha: string;
  fetchedAt: string;
  nodes: SkeletonNode[];
}

export function buildSkeleton(
  state: State,
  sha: string,
  fetchedAt: string,
  nowMs: number,
  waitingNodeIds: ReadonlySet<string> = new Set(),
): Skeleton {
  const shown = shownNodes(state);
  const shownState: State = { ...state, nodes: shown };
  const classes = classifyAll(shownState);
  const shownIds = new Set(shown.map((n) => n.id));
  const fullById = nodesById(state);
  const openDecisions = openDecisionsByNode(shownState, shownIds, fullById);
  const quasi = new Set(
    shown
      .filter((n) => recentlyFinished(n, shownState, nowMs))
      .map((n) => n.id),
  );
  const below = countBelow(
    shownState,
    classes,
    openDecisions,
    quasi,
    waitingNodeIds,
  );
  const openTasks = openTaskByNode(state);
  const nodes: SkeletonNode[] = shown.map((n) => ({
    id: n.id,
    title: n.title,
    stage: n.stage,
    kind: n.kind,
    parent: n.parent,
    start: n.start,
    holdKind: n.hold?.kind ?? null,
    status: classes.get(n.id)!,
    quasiKind: recentlyFinishedKind(n, shownState, nowMs),
    verifyStatus: verificationStatusOf(n, state, fullById, openTasks),
    own: ownBelow(n, classes, openDecisions, quasi, waitingNodeIds),
    below: below.get(n.id)!,
  }));
  return { sha, fetchedAt, nodes };
}
