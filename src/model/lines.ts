/**
 * `line_set` (P5-N099, "The writer"): sets or replaces one plan
 * line's name and purpose. The owner's words; the field, the tool and
 * the two warnings are this node's, not the words themselves (the
 * specification, "What this step settles, and what is the owner's").
 */

import { lineOf } from "./loop.js";
import { NotFoundError, type WriteEvent } from "./store.js";
import { LINE_ID, type Line, type LineOrder, type State } from "./schema.js";

export interface LineSetInput {
  line: string;
  name: string;
  purpose: string;
  /** Why, in one sentence; goes in the commit and the journal. */
  reason: string;
  session?: string;
}

/** Sets `line`'s entry, or replaces it (unlike a fence's name, a
 * line's words are not fixed for the file's life: the owner may amend
 * one). Refused, naming the identifier, when no node's identifier is
 * in that line — a key is never made for a line that does not exist
 * (the specification, "The writer"). */
export function setLine(
  state: State,
  input: LineSetInput,
): { line: Line; event: WriteEvent } {
  if (!LINE_ID.test(input.line)) {
    throw new NotFoundError(`line ${input.line} does not match ${LINE_ID}`);
  }
  if (!state.nodes.some((n) => lineOf(n.id) === input.line)) {
    throw new NotFoundError(
      `refused: no node's identifier is in line ${input.line}. Nothing was committed.`,
    );
  }
  const replacing = state.lines?.[input.line] !== undefined;
  const line: Line = { name: input.name, purpose: input.purpose };
  state.lines = { ...(state.lines ?? {}), [input.line]: line };
  return {
    line,
    event: {
      task: null,
      node: null,
      session: input.session ?? null,
      note: `line_set ${input.line} ${replacing ? "replaced" : "set"}: ${input.reason}`,
    },
  };
}

export interface LineOrderSetInput {
  order: LineOrder;
  /** Why, in one sentence, and what made the order change before —
   * goes in the commit and the journal. */
  reason: string;
  session?: string;
}

/** Sets the whole order the lines are shown in, replacing whatever
 * order stood before (the owner's further criterion on P5-N099):
 * never a line's own change, a node being added, finished or
 * re-read. A line this list omits is unaffected — `sortLineIds`
 * places it after every line the list does name. */
export function setLineOrder(
  state: State,
  input: LineOrderSetInput,
): { order: LineOrder; event: WriteEvent } {
  for (const id of input.order) {
    if (!LINE_ID.test(id)) {
      throw new NotFoundError(`line ${id} does not match ${LINE_ID}`);
    }
  }
  if (new Set(input.order).size !== input.order.length) {
    throw new NotFoundError(
      "refused: lineOrder has a duplicate. Nothing was committed.",
    );
  }
  const order = [...input.order];
  state.lineOrder = order;
  return {
    order,
    event: {
      task: null,
      node: null,
      session: input.session ?? null,
      note: `line_order_set: ${input.reason}`,
    },
  };
}

function lineNumber(id: string): number {
  return Number(id.slice(1));
}

/** The order to show `lineIds` in, above their roots in `docs/plan.md`
 * and the view (P5-N099, criterion 8, and the owner's further
 * criterion): by `order` when given — a line `order` omits sorts
 * after every line it names, in ascending numeric order among the
 * omitted — and otherwise in ascending numeric order of the line's
 * number, ties being impossible since `lineIds` holds no duplicate.
 * Never consults `state.nodes`: the order a node's own stage or
 * presence can move nothing. */
export function sortLineIds(
  lineIds: readonly string[],
  order: LineOrder | undefined,
): string[] {
  if (order === undefined) {
    return [...lineIds].sort((a, b) => lineNumber(a) - lineNumber(b));
  }
  const rank = new Map(order.map((id, i) => [id, i]));
  return [...lineIds].sort((a, b) => {
    const ra = rank.get(a);
    const rb = rank.get(b);
    if (ra !== undefined && rb !== undefined) return ra - rb;
    if (ra !== undefined) return -1;
    if (rb !== undefined) return 1;
    return lineNumber(a) - lineNumber(b);
  });
}
