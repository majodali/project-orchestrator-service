/**
 * Ensures a tool has been dispatched for one (node, point, workflow,
 * subject commit) and reads its verdict (P6-N007, child A2): the one
 * module every tool point calls (the node's note), so A3 and A4 add
 * no dispatch or lookup code of their own (the specification,
 * Criteria of child A3, criterion 3). Idempotent against a retried
 * call on the same key: a closed verdict in the journal is reused
 * with no GitHub call (criterion 10); an open, unclosed line is read
 * again with no new dispatch (criterion 8); the open line is written
 * before the verdict is known, so it survives a close this starts
 * that is then refused (D612).
 */

import type { ToolPoint } from "../model/schema.js";
import type {
  ToolDispatch,
  ToolRunReader,
} from "../planRegister/toolRunClient.js";
import { buildToolInputText, type ToolAttributesInput } from "./attributes.js";
import {
  findToolRun,
  parseToolRunJournal,
  toolRunClosedLine,
  toolRunIdentifier,
  toolRunLine,
  type ToolRunClosedLine,
  type ToolRunLine,
  type ToolRunVerdict,
} from "./ledger.js";

export type ToolCheckOutcome =
  | {
      readonly kind: "passed";
      readonly workflow: string;
      /** The run's own URL (docs/specs/
       * p5-n128-test-result-on-a-criterion.md, Three corrections (1)):
       * filled from the live read or the reused closed journal line,
       * the same two places `failed`'s own `runUrl` comes from. Null
       * when neither carries one. */
      readonly runUrl: string | null;
    }
  | {
      readonly kind: "failed";
      readonly workflow: string;
      readonly runUrl: string | null;
      readonly conclusion: string;
    }
  /** `found`: whether a run was seen running, or none was found at
   * all — the after-merge tool point's own distinction (P6-N007,
   * child A4) between closing `unread` and closing `none`. */
  | {
      readonly kind: "pending";
      readonly workflow: string;
      readonly found: boolean;
    };

export interface EnsureToolRunInput {
  readonly owner: string;
  readonly repo: string;
  readonly workflowFile: string;
  readonly node: string;
  readonly task: string | null;
  readonly point: ToolPoint;
  readonly subjectCommit: string;
  readonly dispatchedRef: string;
  /** Everything `buildToolInputText` needs besides `point`, `toolRun`,
   * `subjectCommit` and `dispatchedRef`, which this function fills in
   * itself. Left out when the caller already knows a run was opened
   * for this key (the after-merge point's own lazy re-read, P6-N007
   * child A4): no dispatch is then possible, so none is needed; given
   * when it is, and the open line turns out to be missing after all,
   * the call refuses rather than guessing a fresh dispatch's
   * attributes. */
  readonly attributes?: Omit<
    ToolAttributesInput,
    "point" | "toolRun" | "subjectCommit" | "dispatchedRef"
  >;
}

export interface EnsureToolRunDeps {
  readonly dispatch: ToolDispatch;
  readonly read: ToolRunReader;
  readonly readJournal: () => Promise<string>;
  readonly appendJournalLine: (
    message: string,
    buildLine: () => string,
  ) => Promise<unknown>;
  readonly now: () => Date;
}

/** Fixed-width ISO-8601 UTC, no milliseconds: the journal's own
 * timestamp format (`src/fire/run.ts`'s `appendMergeWatchLines`),
 * kept so lines stay in lexical == chronological order. */
function isoSeconds(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

function outcomeFromClose(
  workflow: string,
  close: ToolRunClosedLine,
): ToolCheckOutcome {
  if (close.verdict === "passed") {
    return { kind: "passed", workflow, runUrl: close.runUrl ?? null };
  }
  if (close.verdict === "failed") {
    return {
      kind: "failed",
      workflow,
      runUrl: close.runUrl ?? null,
      conclusion: close.conclusion ?? "unknown",
    };
  }
  // "none" or "unread" are A4's own closes (P6-N059): this point
  // never writes either, but a defensive reading treats them as no
  // verdict yet rather than a pass or a fail it never saw. `found`
  // true is the conservative guess: never seen by this path in
  // practice (A4 only ever reaches a line already closed this way
  // once it is no longer "open", so it never asks again).
  return { kind: "pending", workflow, found: true };
}

export async function ensureToolRun(
  deps: EnsureToolRunDeps,
  input: EnsureToolRunInput,
): Promise<ToolCheckOutcome> {
  const identifier = toolRunIdentifier(
    input.node,
    input.point,
    input.workflowFile,
    input.subjectCommit,
  );
  const journal = parseToolRunJournal(await deps.readJournal());
  const existing = findToolRun(journal, identifier);
  if (existing.close !== null) {
    return outcomeFromClose(input.workflowFile, existing.close);
  }

  let open: ToolRunLine | null = existing.open;
  if (open === null) {
    if (input.attributes === undefined) {
      throw new Error(
        `no tool run open for ${identifier} and no attributes given to dispatch one`,
      );
    }
    const dispatchedAt = deps.now();
    const { text } = buildToolInputText({
      ...input.attributes,
      point: input.point,
      toolRun: identifier,
      subjectCommit: input.subjectCommit,
      dispatchedRef: input.dispatchedRef,
    });
    const dispatched = await deps.dispatch.dispatch({
      owner: input.owner,
      repo: input.repo,
      workflowFile: input.workflowFile,
      ref: input.dispatchedRef,
      toolInputText: text,
    });
    const freshOpen: ToolRunLine = {
      ts: isoSeconds(dispatchedAt),
      node: input.node,
      task: input.task,
      point: input.point,
      workflow: input.workflowFile,
      dispatchedRef: input.dispatchedRef,
      refHeadSha: dispatched.refHeadSha,
      subjectCommit: input.subjectCommit,
      identifier,
    };
    await deps.appendJournalLine(`${input.node}: tool run dispatched`, () =>
      toolRunLine(freshOpen),
    );
    open = freshOpen;
  }

  const read = await deps.read.readVerdict({
    owner: input.owner,
    repo: input.repo,
    workflowFile: input.workflowFile,
    headSha: open.refHeadSha,
    dispatchedAt: new Date(open.ts),
    identifier,
  });
  if (read.state === "pending") {
    return {
      kind: "pending",
      workflow: input.workflowFile,
      found: read.found,
    };
  }
  const verdict: ToolRunVerdict = read.state === "passed" ? "passed" : "failed";
  await deps.appendJournalLine(`${input.node}: tool run closed`, () =>
    toolRunClosedLine({
      ts: isoSeconds(deps.now()),
      identifier,
      verdict,
      ...(read.runUrl !== null ? { runUrl: read.runUrl } : {}),
      ...(read.state === "failed" ? { conclusion: read.conclusion } : {}),
    }),
  );
  return read.state === "passed"
    ? { kind: "passed", workflow: input.workflowFile, runUrl: read.runUrl }
    : {
        kind: "failed",
        workflow: input.workflowFile,
        runUrl: read.runUrl,
        conclusion: read.conclusion,
      };
}

/** What the journal already carries for (node, point, workflow,
 * subject commit), read-only: never dispatches, so a `blocked` or
 * `needs-judgment` close can name a verdict, or its absence, without
 * starting any work (A2 criterion 11). */
export interface ToolRunStatus {
  readonly workflow: string;
  readonly verdict: ToolRunVerdict | "pending" | "not-started";
  readonly runUrl?: string;
  readonly conclusion?: string;
}

export function readToolRunStatus(
  journalText: string,
  node: string,
  point: ToolPoint,
  workflow: string,
  subjectCommit: string,
): ToolRunStatus {
  const identifier = toolRunIdentifier(node, point, workflow, subjectCommit);
  const journal = parseToolRunJournal(journalText);
  const { open, close } = findToolRun(journal, identifier);
  if (close !== null) {
    return {
      workflow,
      verdict: close.verdict,
      ...(close.runUrl !== undefined ? { runUrl: close.runUrl } : {}),
      ...(close.conclusion !== undefined
        ? { conclusion: close.conclusion }
        : {}),
    };
  }
  if (open !== null) return { workflow, verdict: "pending" };
  return { workflow, verdict: "not-started" };
}
