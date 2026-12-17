/**
 * A decision's one-line summary (P5-N051, criterion 1): the node
 * panel's list of open decisions shows this instead of the full
 * question, each with "View context" to read the rest.
 */

import { DECISION_SUMMARY_MAX_CHARS, type Decision } from "./schema.js";

/** The question's own first sentence: up to and including its first
 * `.`, `!` or `?`, or the whole (trimmed) question when it carries
 * none. */
function firstSentence(question: string): string {
  const trimmed = question.trim();
  const match = /^[^.!?]*[.!?]/.exec(trimmed);
  return match ? match[0] : trimmed;
}

/** Cuts `text` to `DECISION_SUMMARY_MAX_CHARS`, with an ellipsis when
 * it was longer. Exported for `src/model/standingCloses.ts`'s
 * `approvedBy` refusals (P2-N300, specification §3), which quote a
 * decision's `chosen` and `default` at the same bound this module
 * already cuts a summary at. */
export function cut(text: string): string {
  if (text.length <= DECISION_SUMMARY_MAX_CHARS) return text;
  return `${text.slice(0, DECISION_SUMMARY_MAX_CHARS - 1).trimEnd()}…`;
}

/** `d.summary` when `decision_open` gave one, or else the question's
 * first sentence — either way cut at the same bound. */
export function decisionSummaryText(d: Decision): string {
  return cut(d.summary ?? firstSentence(d.question));
}
