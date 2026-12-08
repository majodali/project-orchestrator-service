/**
 * The worker's account, withheld (P6-N069; P6-N009, child A1, the
 * setting and A1's own mark): what a blind read withholds beyond the
 * pull request's `description` and the verified node's own `summary`,
 * which A1 already withholds in the claim (`applyWithholding`,
 * `src/stateTools.ts`). This module decides one thing — is a
 * decision worker-raised, and is a read of a node blind — and marks
 * fields withheld the one way A1 already does, so the claim's own
 * decisions block, `plan_read` and `open_decisions` cannot drift
 * (the specification, criterion 13).
 *
 * A **worker-raised decision** is one whose origin task is an
 * `execute` task on the node it sits on. An origin that cannot be
 * read — from neither the decision's own `rationale` nor the
 * journal — is withheld too, fail closed (criteria 2 and 3).
 *
 * A **blind read** is a read, while `review.withholdWorkerAccount` is
 * on, made for the blind reviewer of a node under verification: the
 * caller's `session` holds the open `verify` task on the read node's
 * own check node, or on the check node of an ancestor under
 * verification (the higher review's case). A read naming no session
 * withholds too, fail closed (criteria 7 and 8). A node that is
 * neither under verification nor below one answers in full, whatever
 * the setting (criterion 11).
 */

import { childrenOf } from "./check.js";
import { originsOfDecisions, type DecisionOrigin } from "./decisionOrigins.js";
import { ancestorsOf, openCheckNodes } from "./loop.js";
import { WITHHELD } from "../review/settings.js";
import type { Decision, Node, State, Task } from "./schema.js";

export interface DecisionWithholding {
  readonly withhold: boolean;
  /** Present only when `withhold` is true for want of a readable
   * origin (criterion 3): names why, for the answer to pass on. */
  readonly reason?: string;
}

function classifyOne(
  decision: Pick<Decision, "node">,
  origin: DecisionOrigin,
  tasksById: ReadonlyMap<string, Task>,
): DecisionWithholding {
  if (origin.task === null) {
    return {
      withhold: true,
      reason:
        "its origin could not be read, from neither the rationale nor the journal; withheld fail closed",
    };
  }
  const task = tasksById.get(origin.task);
  if (!task) {
    return {
      withhold: true,
      reason: `its origin names task ${origin.task}, which is not on the plan; withheld fail closed`,
    };
  }
  return { withhold: task.step === "execute" && task.node === decision.node };
}

/**
 * `decisions`, classified as worker-raised or not (criterion 2), fail
 * closed when a decision's origin cannot be read (criterion 3) — read
 * once from `journalText`, so every blind surface classifies the
 * same decision the same way.
 */
function classifyDecisionsOf(
  state: State,
  journalText: string,
  decisions: readonly Decision[],
): ReadonlyMap<string, DecisionWithholding> {
  const origins = originsOfDecisions(journalText, decisions);
  const tasksById = new Map(state.tasks.map((t) => [t.id, t]));
  const out = new Map<string, DecisionWithholding>();
  for (const d of decisions) {
    out.set(
      d.id,
      classifyOne(
        d,
        origins.get(d.id) ?? { task: null, session: null },
        tasksById,
      ),
    );
  }
  return out;
}

/** Every decision of `state`, classified the same way
 * `classifyDecisionsOfNode` classifies one node's own (used where the
 * caller, like `open_decisions`, spans more than one node). */
export function classifyDecisions(
  state: State,
  journalText: string,
): ReadonlyMap<string, DecisionWithholding> {
  return classifyDecisionsOf(state, journalText, state.decisions);
}

/** Only `nodeId`'s own decisions, classified (criterion 4, 5): the
 * claim's own decisions block withholds a worker-raised decision of
 * the verified node alone, never an ancestor's own, whatever that
 * ancestor decision's own origin — restricting the classified set to
 * `nodeId` here, rather than filtering the result, is what keeps that
 * guarantee regardless of a coincidence elsewhere in the chain. */
export function classifyDecisionsOfNode(
  state: State,
  journalText: string,
  nodeId: string,
): ReadonlyMap<string, DecisionWithholding> {
  return classifyDecisionsOf(
    state,
    journalText,
    state.decisions.filter((d) => d.node === nodeId),
  );
}

const WITHHOLDABLE_DECISION_FIELDS = [
  "question",
  "options",
  "default",
  "chosen",
  "rationale",
  "ownerWords",
] as const;

/**
 * A1's own mark, reused for a decision (criterion 13): whichever of
 * `question`, `options`, `default`, `chosen`, `rationale` and
 * `ownerWords` are keys of `record` are replaced with `WITHHELD`,
 * never dropped; every other key of `record`, including `id`, `node`,
 * `decided`, `source` and `parked` where present, is untouched. One
 * function, called the same way by the claim's own decisions block,
 * `plan_read` and `open_decisions` — each keeps a different set of
 * fields beside the withheld ones, but none can mark a different set
 * of them withheld, or mark them a different way.
 */
export function withholdDecisionRecord(
  record: Record<string, unknown>,
  reason?: string,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...record };
  for (const key of WITHHOLDABLE_DECISION_FIELDS) {
    if (key in out) out[key] = WITHHELD;
  }
  if (reason !== undefined) out.originUnreadable = reason;
  return out;
}

/**
 * An `execute` task's own account (criterion 9): `summary`, `notes`
 * and `showcase` marked withheld rather than dropped, whether or not
 * the task carried one, so neither field's presence tells a blind
 * reviewer anything the setting is meant to hide. Any other step's
 * task is untouched (criterion 10).
 */
export function withholdExecuteTaskAccount<T extends { step: string }>(
  task: T,
): T {
  if (task.step !== "execute") return task;
  return { ...task, summary: WITHHELD, notes: WITHHELD, showcase: WITHHELD };
}

/**
 * The check nodes that put a read of `nodeId` in the window a blind
 * read reduces (criteria 7 and 11): `nodeId`'s own open check node
 * (`openCheckNodes`, `src/model/loop.ts`, the same test a node's own
 * `verifying` stage rests on), and each ancestor's, nearest first.
 * Empty when `nodeId` is neither under verification nor below a node
 * that is — a `plan_read` of such a node answers in full, whatever
 * the setting (criterion 11).
 */
export function verificationWindow(state: State, nodeId: string): Node[] {
  const byId = new Map(state.nodes.map((n) => [n.id, n]));
  const node = byId.get(nodeId);
  if (!node) return [];
  const children = childrenOf(state);
  const checks: Node[] = [...openCheckNodes(node, children)];
  for (const ancestor of ancestorsOf(node, byId)) {
    checks.push(...openCheckNodes(ancestor, children));
  }
  return checks;
}

export interface BlindRead {
  readonly blind: boolean;
  /** Present only when blind for want of a session (criterion 8). */
  readonly reason?: string;
}

/**
 * Whether a read of `nodeId`, naming `session`, is blind (criterion
 * 7): `settingOn`, `nodeId` is under verification or below a node
 * that is, and either no session is named — withheld fail closed,
 * criterion 8, ask 1's default — or the named session holds the open
 * `verify` task on the window's own check node.
 */
export function blindRead(
  state: State,
  nodeId: string,
  session: string | null | undefined,
  settingOn: boolean,
): BlindRead {
  if (!settingOn) return { blind: false };
  const checks = verificationWindow(state, nodeId);
  if (checks.length === 0) return { blind: false };
  if (session === undefined || session === null || session === "") {
    return { blind: true, reason: "withheld for want of a session" };
  }
  const held = checks.some((check) =>
    state.tasks.some(
      (t) =>
        t.node === check.id &&
        t.step === "verify" &&
        t.status === "open" &&
        t.session === session,
    ),
  );
  return { blind: held };
}
