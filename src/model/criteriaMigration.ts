/**
 * `criteria_from_notes` (node P5-N126, docs/specs/
 * p5-n092-criterion-status.md, "The note migration"): writes the
 * `criteria` field, in one commit, on every work node whose note
 * answers a list by `./criteriaFromNote.ts`'s rule. A pull request
 * cannot do this — `checks.yml`'s own "Service-owned files untouched"
 * step fails any that changes `orchestration/state.json` — so this is
 * a maintenance tool beside `project_reset`, run under an open task,
 * taking no criteria data of its own: it reads the notes itself.
 *
 * A node is skipped, named with its reason, when another session's
 * task is open on it; the caller's own open task (named by `task`) is
 * never a reason to skip. A node already carrying the field — every
 * one, on a second run — is counted, not written, and no note is ever
 * edited.
 */

import { openTaskByNode } from "./check.js";
import { criteriaOf } from "./criteriaFromNote.js";
import { NotFoundError, type WriteEvent } from "./store.js";
import type { State } from "./schema.js";

export interface CriteriaFromNotesInput {
  /** The open task this write is part of. */
  task: string;
  /** Why, in one sentence; goes in the journal. */
  reason: string;
  session?: string;
}

export interface CriteriaFromNotesResult {
  /** Work nodes the field was just written on. */
  written: string[];
  /** Work nodes that already carried the field. */
  alreadyHadField: string[];
  /** Work nodes the rule answers a list for but that were left alone,
   * each with why. */
  skipped: Array<{ node: string; reason: string }>;
  event: WriteEvent;
}

/** Applies `criteria_from_notes`: for every work node `criteriaOf`
 * answers a list for, writes `criteria` from that list unless the
 * node already carries the field or another session's task is open
 * on it. Pure: refuses, with nothing committed, only when `task` is
 * not an open task. */
export function migrateCriteriaFromNotes(
  state: State,
  input: CriteriaFromNotesInput,
): CriteriaFromNotesResult {
  const task = state.tasks.find((t) => t.id === input.task);
  if (!task || task.status !== "open") {
    throw new NotFoundError(
      `refused: ${input.task} is not an open task. Nothing was committed.`,
    );
  }
  const openTasks = openTaskByNode(state);
  const written: string[] = [];
  const alreadyHadField: string[] = [];
  const skipped: Array<{ node: string; reason: string }> = [];
  for (const node of state.nodes) {
    if (node.kind !== "work") continue;
    const result = criteriaOf(node.note);
    if (result.kind !== "list") continue;
    if (node.criteria !== undefined) {
      alreadyHadField.push(node.id);
      continue;
    }
    const openElsewhere = (openTasks.get(node.id) ?? []).filter(
      (t) => t !== input.task,
    );
    if (openElsewhere.length > 0) {
      skipped.push({
        node: node.id,
        reason: `task ${openElsewhere.join(", ")} open on it`,
      });
      continue;
    }
    node.criteria = result.items.map((i) => ({ id: i.number, text: i.text }));
    written.push(node.id);
  }
  const summary =
    `wrote ${written.length}, ${alreadyHadField.length} already carried ` +
    `the field, skipped ${skipped.length}` +
    (skipped.length > 0
      ? ` (${skipped.map((s) => `${s.node}: ${s.reason}`).join("; ")})`
      : "");
  return {
    written,
    alreadyHadField,
    skipped,
    event: {
      task: input.task,
      node: null,
      session: input.session ?? null,
      note: `criteria_from_notes: ${summary}. ${input.reason}`,
    },
  };
}
