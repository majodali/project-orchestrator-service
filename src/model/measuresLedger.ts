/**
 * The two journal events P5-N101 child 4 adds (the specification,
 * "Six refinements to the plan", 1 and 2): `step-offered`, written by
 * `src/model/store.ts` around every commit for each (node, step) pair
 * `stepsNewlyOffered` (./loop.ts) answers; `close-refused`, written by
 * `src/stateTools.ts` for a `task_close` call that is refused outright,
 * nothing committed. Parsing and building only, no I/O — mirrors
 * `src/model/runLedger.ts`'s own split.
 */

import type { Step } from "./schema.js";
import type { StateStore } from "./store.js";

export interface StepOfferedLine {
  readonly ts: string;
  readonly node: string;
  readonly step: Step;
}

/** Builds a `step-offered` journal line. */
export function stepOfferedLine(line: StepOfferedLine): string {
  return JSON.stringify({
    ts: line.ts,
    event: "step-offered",
    node: line.node,
    step: line.step,
  });
}

export interface CloseRefusedLine {
  readonly ts: string;
  /** The task `task_close` was called for, when the call named one
   * that exists; null when it did not (such as "no task Tnnn"). */
  readonly task: string | null;
  /** The task's own node, when it could be found; null otherwise. */
  readonly node: string | null;
  readonly session: string | null;
  /** The refusal's own message, the same text the call's own answer
   * carried. */
  readonly reason: string;
}

/** Builds a `close-refused` journal line. */
export function closeRefusedLine(line: CloseRefusedLine): string {
  return JSON.stringify({
    ts: line.ts,
    event: "close-refused",
    task: line.task,
    node: line.node,
    session: line.session,
    reason: line.reason,
  });
}

/** Appends one `close-refused` journal line for a `task_close` call
 * that was refused outright, nothing committed (mirrors
 * `src/planRegister/pullRequests.ts`'s `appendMergeRefusalLine`, the
 * same shape for a refused merge): a commit of its own, never
 * retried because of it, and never thrown past — the caller logs a
 * failure here and still answers the refusal it already had. */
export async function appendCloseRefusedLine(
  store: StateStore,
  context: {
    task: string | null;
    node: string | null;
    session: string | null;
    reason: string;
  },
  now: Date,
): Promise<void> {
  const ts = now.toISOString().replace(/\.\d{3}Z$/, "Z");
  await store.appendJournalLine(
    `${context.task ?? "task_close"}: close refused`,
    () =>
      closeRefusedLine({
        ts,
        task: context.task,
        node: context.node,
        session: context.session,
        reason: context.reason,
      }),
  );
}

function isString(value: unknown): value is string {
  return typeof value === "string";
}

function isStep(value: unknown): value is Step {
  return (
    value === "plan" ||
    value === "specify" ||
    value === "break down" ||
    value === "execute" ||
    value === "verify"
  );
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

/** Parses every `step-offered` line of a journal's text. A line that
 * is not JSON, or JSON missing a field its shape needs, is skipped
 * rather than thrown on (mirrors `src/fire/ledger.ts`'s `parseJournal`). */
export function parseStepOfferedLines(text: string): StepOfferedLine[] {
  const out: StepOfferedLine[] = [];
  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    if (line === "") continue;
    const obj = parseLine(line);
    if (obj === null) continue;
    if (
      obj.event === "step-offered" &&
      isString(obj.ts) &&
      isString(obj.node) &&
      isStep(obj.step)
    ) {
      out.push({ ts: obj.ts, node: obj.node, step: obj.step });
    }
  }
  return out;
}

/** Parses every `close-refused` line of a journal's text. */
export function parseCloseRefusedLines(text: string): CloseRefusedLine[] {
  const out: CloseRefusedLine[] = [];
  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    if (line === "") continue;
    const obj = parseLine(line);
    if (obj === null) continue;
    if (
      obj.event === "close-refused" &&
      isString(obj.ts) &&
      isString(obj.reason)
    ) {
      out.push({
        ts: obj.ts,
        task: isString(obj.task) ? obj.task : null,
        node: isString(obj.node) ? obj.node : null,
        session: isString(obj.session) ? obj.session : null,
        reason: obj.reason,
      });
    }
  }
  return out;
}
