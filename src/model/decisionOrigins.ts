/**
 * Where an open decision came from: the task and the session that
 * raised it (P5-N007, C2 of docs/specs/p5-n005-attached-assistant.md).
 * Neither field is on the decision record itself (src/model/
 * schema.ts); both are read back from `orchestration/journal.jsonl`'s
 * own `state-written` lines (src/model/store.ts).
 *
 * A decision from the standalone `decision_open` tool carries its own
 * line, whose note is `decision_open <id>: <question>`: its `task`
 * and `session` are this decision's origin directly.
 *
 * A decision from a task's `asks` at close shares its line with
 * every other ask of the same close (`closeTask`, src/model/loop.ts):
 * the note is `task_close <taskId> ...`, and the decision's own
 * `rationale` is always `Asked by <taskId> at close.`, which is how
 * one is told from the other.
 *
 * Neither line exists for a decision that predates the journal, or
 * was written some other way (an import, a fixture): both fields are
 * null for it.
 */

import type { Decision } from "./schema.js";

export interface DecisionOrigin {
  readonly task: string | null;
  readonly session: string | null;
}

function isString(value: unknown): value is string {
  return typeof value === "string";
}

function parseLine(raw: string): Record<string, unknown> | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : null;
}

interface StateWrittenLine {
  readonly task: string | null;
  readonly session: string | null;
  readonly note: string;
}

/** Every `state-written` line of the journal, in file order. */
function parseStateWritten(journalText: string): StateWrittenLine[] {
  const out: StateWrittenLine[] = [];
  for (const rawLine of journalText.split("\n")) {
    const line = rawLine.trim();
    if (line === "") continue;
    const obj = parseLine(line);
    if (obj === null || obj.event !== "state-written" || !isString(obj.note))
      continue;
    out.push({
      task: isString(obj.task) ? obj.task : null,
      session: isString(obj.session) ? obj.session : null,
      note: obj.note,
    });
  }
  return out;
}

const DECISION_OPEN_NOTE = /^decision_open (\S+):/;
const ASKED_BY_RATIONALE = /^Asked by (T\d+) at close\.$/;

/**
 * The task and session that raised each of `decisions`, read from
 * `journalText` (`orchestration/journal.jsonl` at the commit the
 * decisions themselves were read at).
 */
export function originsOfDecisions(
  journalText: string,
  decisions: readonly Decision[],
): Map<string, DecisionOrigin> {
  const lines = parseStateWritten(journalText);
  const byDecisionOpen = new Map<string, StateWrittenLine>();
  const byTaskClose = new Map<string, StateWrittenLine>();
  for (const line of lines) {
    const opened = DECISION_OPEN_NOTE.exec(line.note);
    if (opened) byDecisionOpen.set(opened[1]!, line);
    if (line.note.startsWith("task_close ") && line.task !== null) {
      byTaskClose.set(line.task, line);
    }
  }

  const out = new Map<string, DecisionOrigin>();
  for (const d of decisions) {
    const direct = byDecisionOpen.get(d.id);
    if (direct) {
      out.set(d.id, { task: direct.task, session: direct.session });
      continue;
    }
    const askedBy = d.rationale ? ASKED_BY_RATIONALE.exec(d.rationale) : null;
    if (askedBy) {
      const taskId = askedBy[1]!;
      const closedLine = byTaskClose.get(taskId);
      out.set(d.id, {
        task: taskId,
        session: closedLine ? closedLine.session : null,
      });
      continue;
    }
    out.set(d.id, { task: null, session: null });
  }
  return out;
}
