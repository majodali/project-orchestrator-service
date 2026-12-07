/**
 * `line_set` (P5-N099, "The writer"): sets or replaces one plan
 * line's name and purpose. The owner's words; the field, the tool and
 * the two warnings are this node's, not the words themselves (the
 * specification, "What this step settles, and what is the owner's").
 */

import { lineOf } from "./loop.js";
import { NotFoundError, type WriteEvent } from "./store.js";
import { LINE_ID, type Line, type State } from "./schema.js";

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
