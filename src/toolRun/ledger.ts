/**
 * The tool run (P6-N007, child A2; docs/specs/
 * p6-n007-tool-points-in-the-service.md, Criteria of child A2): one
 * `tool-run` journal line per dispatch, closed by one `tool-run-closed`
 * line carrying the verdict (criterion 7), the merge watch's own shape
 * (`src/fire/ledger.ts`'s `MergeWatchLine`/`MergeWatchCloseLine`).
 * Parsing only, no I/O: derived from the journal alone, nothing of a
 * run ever reaches `orchestration/state.json` (criterion 10 of the
 * node; A4's own, P6-N059).
 */

import type { ToolPoint } from "../model/schema.js";

/** A pure function of `node`, `point`, `workflow` and `subjectCommit`
 * (the specification, correction 3): no counter is kept, and a second
 * attempt on the same key computes the same identifier (criterion 4).
 */
export function toolRunIdentifier(
  node: string,
  point: ToolPoint,
  workflow: string,
  subjectCommit: string,
): string {
  return `${node}:${point}:${workflow}@${subjectCommit.slice(0, 12)}`;
}

/** Opened by a dispatch, before the close or claim that started it is
 * known to succeed (D612): the node, the task, the point, the
 * workflow, the dispatched ref and its recorded head, the subject
 * commit, the pure identifier and the time. */
export interface ToolRunLine {
  readonly ts: string;
  readonly node: string;
  readonly task: string | null;
  readonly point: ToolPoint;
  readonly workflow: string;
  readonly dispatchedRef: string;
  readonly refHeadSha: string;
  readonly subjectCommit: string;
  readonly identifier: string;
}

export const TOOL_RUN_VERDICTS = [
  "passed",
  "failed",
  "none",
  "unread",
] as const;
export type ToolRunVerdict = (typeof TOOL_RUN_VERDICTS)[number];

/** Closes a `ToolRunLine` of the same `identifier`: `runUrl` and
 * `conclusion` are present on `passed` and `failed`, never on `none`
 * or `unread` (A4's own closes, P6-N059). */
export interface ToolRunClosedLine {
  readonly ts: string;
  readonly identifier: string;
  readonly verdict: ToolRunVerdict;
  readonly runUrl?: string;
  readonly conclusion?: string;
}

export function toolRunLine(line: ToolRunLine): string {
  return JSON.stringify({ event: "tool-run", ...line });
}

export function toolRunClosedLine(line: ToolRunClosedLine): string {
  return JSON.stringify({ event: "tool-run-closed", ...line });
}

export interface ParsedToolRunJournal {
  readonly opens: readonly ToolRunLine[];
  readonly closes: readonly ToolRunClosedLine[];
}

function isString(value: unknown): value is string {
  return typeof value === "string";
}

function isToolPoint(value: unknown): value is ToolPoint {
  return (
    value === "beforeClose" || value === "atVerify" || value === "afterMerge"
  );
}

function isToolRunVerdict(value: unknown): value is ToolRunVerdict {
  return (
    typeof value === "string" &&
    (TOOL_RUN_VERDICTS as readonly string[]).includes(value)
  );
}

/** Every `tool-run` and `tool-run-closed` line in the journal's text,
 * in file order. A line that is not JSON, or JSON missing a field its
 * own shape needs, is skipped rather than thrown on — the service
 * reads what it itself wrote, but still as data, not trusted blindly
 * (`src/fire/ledger.ts`'s `parseJournal` does the same). */
export function parseToolRunJournal(text: string): ParsedToolRunJournal {
  const opens: ToolRunLine[] = [];
  const closes: ToolRunClosedLine[] = [];
  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    if (line === "") continue;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      continue;
    }
    if (typeof value !== "object" || value === null) continue;
    const obj = value as Record<string, unknown>;
    if (
      obj.event === "tool-run" &&
      isString(obj.ts) &&
      isString(obj.node) &&
      isToolPoint(obj.point) &&
      isString(obj.workflow) &&
      isString(obj.dispatchedRef) &&
      isString(obj.refHeadSha) &&
      isString(obj.subjectCommit) &&
      isString(obj.identifier)
    ) {
      opens.push({
        ts: obj.ts,
        node: obj.node,
        task: isString(obj.task) ? obj.task : null,
        point: obj.point,
        workflow: obj.workflow,
        dispatchedRef: obj.dispatchedRef,
        refHeadSha: obj.refHeadSha,
        subjectCommit: obj.subjectCommit,
        identifier: obj.identifier,
      });
    } else if (
      obj.event === "tool-run-closed" &&
      isString(obj.ts) &&
      isString(obj.identifier) &&
      isToolRunVerdict(obj.verdict)
    ) {
      closes.push({
        ts: obj.ts,
        identifier: obj.identifier,
        verdict: obj.verdict,
        ...(isString(obj.runUrl) ? { runUrl: obj.runUrl } : {}),
        ...(isString(obj.conclusion) ? { conclusion: obj.conclusion } : {}),
      });
    }
  }
  return { opens, closes };
}

/** The identifier's own open line (the latest, when more than one was
 * ever written) and its closing line, when one exists. */
export function findToolRun(
  journal: ParsedToolRunJournal,
  identifier: string,
): { open: ToolRunLine | null; close: ToolRunClosedLine | null } {
  const opensFor = journal.opens.filter((o) => o.identifier === identifier);
  const open = opensFor.length > 0 ? opensFor[opensFor.length - 1]! : null;
  const close = journal.closes.find((c) => c.identifier === identifier) ?? null;
  return { open, close };
}
