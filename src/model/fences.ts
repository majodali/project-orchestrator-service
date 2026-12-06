/**
 * `fence_add` (P6-N005, child A1; docs/specs/
 * p6-n005-fence-in-the-service.md, Approval and The tool). The
 * registry's resolution, the admission rule and the matcher are pure
 * and live in check.ts, which this reuses rather than duplicates: a
 * node's own `fence` field, and the execute close's two refusals
 * against it, are child A2's (not built here).
 */

import {
  disjointnessFailure,
  matchesFencePattern,
  resolveFencePure,
  type ResolvedFence,
} from "./check.js";
import { NotFoundError, type WriteEvent } from "./store.js";
import {
  FENCE_NAME,
  type Fence,
  type FenceRole,
  type Node,
  type State,
} from "./schema.js";

export type { ResolvedFence };
export { matchesFencePattern };

/** Resolves a fence to its `include`, `exclude` and `roles`, recursing
 * to a root (the specification, Resolving and Role names). Throws
 * `NotFoundError` on an unknown name or a `derivesFrom` cycle — the
 * invariants refuse both from ever landing in a committed file, so
 * this is reached only when a caller names a fence that is not (yet,
 * or any longer) in a valid registry. */
export function resolveFence(state: State, name: string): ResolvedFence {
  const resolved = resolveFencePure(state, name);
  if (resolved === null) {
    throw new NotFoundError(
      `no fence ${name}, or its derivesFrom chain does not reach a root without a cycle`,
    );
  }
  return resolved;
}

/** Whether `path` is inside a resolved fence: at least one `include`
 * entry matches and no `exclude` entry does (the specification, Inside
 * the fence; and the plan, Inside the fence). Order does not matter. */
export function insideFence(path: string, resolved: ResolvedFence): boolean {
  if (!resolved.include.some((p) => matchesFencePattern(path, p))) {
    return false;
  }
  return !resolved.exclude.some((p) => matchesFencePattern(path, p));
}

/** Refuses setting `fence` on a node: an unknown name (invariant 12),
 * or one whose resolved `roles` omit `implementer`, the execute close
 * being the only close checked against a fence today (the service's
 * specification, Role names, and ask 1; D427). `null` or `undefined`
 * (no fence, or nothing to change) is always allowed. Called wherever
 * a node's `fence` is set: `node_add`, `node_update` and a `specify`
 * step's `task_close` (P6-N005, child A2). */
export function assertFenceAssignable(
  state: State,
  fence: string | null | undefined,
): void {
  if (fence === null || fence === undefined) return;
  if (state.fences?.[fence] === undefined) {
    throw new NotFoundError(
      `refused: fence ${fence} is not in the registry. Nothing was committed.`,
    );
  }
  const resolved = resolveFence(state, fence);
  if (resolved.roles !== null && !resolved.roles.includes("implementer")) {
    throw new NotFoundError(
      `refused: fence ${fence}'s resolved roles (${resolved.roles.join(", ")}) omit implementer, the only role a close is checked against today. Nothing was committed.`,
    );
  }
}

/** The disjointness rule's refusal (docs/plans/
 * p6-n006-acceptance-check-on-a-node.md, The disjointness rule): when
 * `node` carries both a fence and an acceptance check, every path of
 * the latter must be provably disjoint from the former, or the write
 * is refused, naming the path, the fence entry and that case 1 (an
 * exclusion covering it) failed too — nothing committed. A node with
 * no fence takes any acceptance check (case 9); called wherever either
 * field is set: `node_add`, `node_update` and a `specify` step's
 * `task_close`. */
export function assertAcceptanceCheckDisjoint(state: State, node: Node): void {
  const fence = node.fence ?? null;
  const acceptanceCheck = node.acceptanceCheck ?? null;
  if (fence === null || acceptanceCheck === null) return;
  const resolved = resolveFence(state, fence);
  for (const path of acceptanceCheck.paths) {
    const failure = disjointnessFailure(path, resolved);
    if (failure !== null) {
      throw new NotFoundError(
        `refused: ${failure.path} is not provably disjoint from fence ` +
          `${fence}: not covered by an exclusion (case 1), and not ` +
          `divergent from its include entry ${failure.fenceEntry} (case ` +
          `2). Nothing was committed.`,
      );
    }
  }
}

export interface FenceAddInput {
  name: string;
  /** A root fence's patterns, 1 to 100; absent for a derived fence. */
  patterns?: string[];
  /** Another fence's name; null for a root fence. */
  derivesFrom?: string | null;
  select?: string[];
  exclude?: string[];
  roles?: FenceRole[];
  note?: string | null;
  /** The identifier of a **closed** decision approving a root fence,
   * beside `ownerInstruction` (D428, the specification, Approval). */
  approvedBy?: string;
  /** Only when the owner dictated this exact root fence to the session
   * in this conversation: their words, quoted. The same field
   * `authorize` (src/stateTools.ts) reads to authorize the write
   * itself; a root fence's own approval reads it again here, since the
   * two are different requirements that happen to share one field,
   * exactly as the specification says ("as every other owner-dictated
   * write does"). */
  ownerInstruction?: string;
  session?: string;
}

/** Applies a `fence_add`: builds the record from the input and adds it
 * under the name, refusing a name already in the registry (the
 * specification, Named fences: the registry and Approval). A root
 * fence needs `ownerInstruction` or a closed `approvedBy` decision.
 * Every other invariant — the pattern syntax, the admission rule, the
 * roles subset, the registry's shape — is the schema's and the
 * checker's: a write that fails one is refused before anything
 * commits, by the store's own trial. */
export function addFence(
  state: State,
  input: FenceAddInput,
): { fence: Fence; event: WriteEvent } {
  if (!FENCE_NAME.test(input.name)) {
    throw new NotFoundError(
      `fence name ${input.name} does not match ${FENCE_NAME}`,
    );
  }
  if (state.fences?.[input.name] !== undefined) {
    throw new NotFoundError(
      `refused: a fence named ${input.name} already exists; a fence is never redefined. Nothing was committed.`,
    );
  }
  const derivesFrom = input.derivesFrom ?? null;
  let approval = "";
  if (derivesFrom === null) {
    const owner = input.ownerInstruction?.trim();
    if (owner) {
      approval = "by ownerInstruction";
    } else if (input.approvedBy !== undefined) {
      const decision = state.decisions.find((d) => d.id === input.approvedBy);
      if (!decision) {
        throw new NotFoundError(
          `refused: approvedBy names ${input.approvedBy}, which is not a decision. Nothing was committed.`,
        );
      }
      if (decision.chosen === null) {
        throw new NotFoundError(
          `refused: approvedBy names ${input.approvedBy}, which is still open; a root fence needs a closed decision. Nothing was committed.`,
        );
      }
      approval = `by approvedBy ${input.approvedBy}`;
    } else {
      throw new NotFoundError(
        "refused: adding a root fence needs ownerInstruction or approvedBy naming a closed decision. Nothing was committed.",
      );
    }
  }
  const fence: Fence =
    derivesFrom === null
      ? {
          patterns: input.patterns ?? [],
          derivesFrom: null,
          ...(input.roles !== undefined ? { roles: input.roles } : {}),
          note: input.note ?? null,
        }
      : {
          derivesFrom,
          ...(input.select !== undefined ? { select: input.select } : {}),
          ...(input.exclude !== undefined ? { exclude: input.exclude } : {}),
          ...(input.roles !== undefined ? { roles: input.roles } : {}),
          note: input.note ?? null,
        };
  state.fences = { ...(state.fences ?? {}), [input.name]: fence };
  const kind =
    derivesFrom === null
      ? `root fence${approval ? ` (${approval})` : ""}`
      : `derived fence from ${derivesFrom}`;
  return {
    fence,
    event: {
      task: null,
      node: null,
      session: input.session ?? null,
      note: `fence_add ${input.name}: ${kind}`,
    },
  };
}
