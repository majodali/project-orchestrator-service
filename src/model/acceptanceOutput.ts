/**
 * A verify close's acceptance output, bounded at storage
 * (docs/plans/p6-n006-acceptance-check-on-a-node.md, The refusals at
 * two closes): over `ACCEPTANCE_OUTPUT_BOUND_CHARS` characters, the
 * first and last `ACCEPTANCE_OUTPUT_KEEP_CHARS` are kept and the
 * middle replaced by one line counting what was dropped. The refusal
 * over `ACCEPTANCE_OUTPUT_MAX_CHARS` is the caller's: this never
 * refuses, only bounds.
 */

import {
  ACCEPTANCE_OUTPUT_BOUND_CHARS,
  ACCEPTANCE_OUTPUT_KEEP_CHARS,
} from "./schema.js";

export function boundAcceptanceOutput(output: string): string {
  if (output.length <= ACCEPTANCE_OUTPUT_BOUND_CHARS) return output;
  const head = output.slice(0, ACCEPTANCE_OUTPUT_KEEP_CHARS);
  const tail = output.slice(output.length - ACCEPTANCE_OUTPUT_KEEP_CHARS);
  const dropped = output.length - 2 * ACCEPTANCE_OUTPUT_KEEP_CHARS;
  return `${head}\n… ${dropped} characters dropped …\n${tail}`;
}
