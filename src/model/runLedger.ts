/**
 * The run's own journal lines (docs/process/runs.md; P6-N010):
 * `run-started`, `run-ended` and `run-wake-unanswered`, parsed the way
 * `src/fire/ledger.ts` parses `fired`/`fire-429` — pure, no I/O, the
 * live state derived by replay so nothing is added to a node's own
 * record.
 */

export interface RunBudgetShape {
  readonly pullRequests: number | null;
  readonly until: string | null;
}

export interface RunStartedLine {
  readonly ts: string;
  readonly node: string;
  readonly number: number;
  readonly budget: RunBudgetShape;
}

export type RunEndReason = "budget" | "done";

export interface RunFigures {
  readonly pullRequests: number;
  readonly untilPassed: boolean;
}

export interface RunEndedLine {
  readonly ts: string;
  readonly node: string;
  readonly number: number;
  /** The run's own `run-started` timestamp, or null when it lies
   * outside the journal window this read covers (P6-N010, F7). */
  readonly startedAt: string | null;
  readonly reason: RunEndReason;
  readonly figures: RunFigures;
  readonly mailbox: string | null;
}

export const RUN_WAKE_UNANSWERED_REASONS = [
  "cap",
  "refused",
  "no-mailbox",
  "disabled",
] as const;
export type RunWakeUnansweredReason =
  (typeof RUN_WAKE_UNANSWERED_REASONS)[number];

export interface RunWakeUnansweredLine {
  readonly ts: string;
  readonly node: string;
  readonly number: number;
  readonly reason: RunWakeUnansweredReason;
  /** Bounded the same way a merge watch's or a watch's own unanswered
   * detail is. */
  readonly detail?: string;
}

export interface ParsedRunJournal {
  readonly runStarted: readonly RunStartedLine[];
  readonly runEnded: readonly RunEndedLine[];
  readonly runWakeUnanswered: readonly RunWakeUnansweredLine[];
}

function isString(value: unknown): value is string {
  return typeof value === "string";
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isRunWakeUnansweredReason(
  value: unknown,
): value is RunWakeUnansweredReason {
  return (
    typeof value === "string" &&
    (RUN_WAKE_UNANSWERED_REASONS as readonly string[]).includes(value)
  );
}

function asBudgetShape(value: unknown): RunBudgetShape | null {
  if (typeof value !== "object" || value === null) return null;
  const rec = value as Record<string, unknown>;
  const pullRequests = rec.pullRequests;
  const until = rec.until;
  if (
    (pullRequests === null || isFiniteNumber(pullRequests)) &&
    (until === null || isString(until))
  ) {
    return {
      pullRequests: pullRequests === null ? null : pullRequests,
      until: until === null ? null : until,
    };
  }
  return null;
}

function asFigures(value: unknown): RunFigures | null {
  if (typeof value !== "object" || value === null) return null;
  const rec = value as Record<string, unknown>;
  if (
    !isFiniteNumber(rec.pullRequests) ||
    typeof rec.untilPassed !== "boolean"
  ) {
    return null;
  }
  return { pullRequests: rec.pullRequests, untilPassed: rec.untilPassed };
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

/** Parses every run line of a journal's text. A line that is not
 * JSON, or JSON missing a field its shape needs, is skipped rather
 * than thrown on — the service reads what it itself wrote, but still
 * as data, not trusted blindly (mirrors `src/fire/ledger.ts`'s
 * `parseJournal`). */
export function parseRunJournal(text: string): ParsedRunJournal {
  const runStarted: RunStartedLine[] = [];
  const runEnded: RunEndedLine[] = [];
  const runWakeUnanswered: RunWakeUnansweredLine[] = [];
  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    if (line === "") continue;
    const obj = parseLine(line);
    if (obj === null) continue;
    if (
      obj.event === "run-started" &&
      isString(obj.ts) &&
      isString(obj.node) &&
      isFiniteNumber(obj.number)
    ) {
      const budget = asBudgetShape(obj.budget);
      if (budget) {
        runStarted.push({
          ts: obj.ts,
          node: obj.node,
          number: obj.number,
          budget,
        });
      }
    } else if (
      obj.event === "run-ended" &&
      isString(obj.ts) &&
      isString(obj.node) &&
      isFiniteNumber(obj.number) &&
      (obj.reason === "budget" || obj.reason === "done")
    ) {
      const figures = asFigures(obj.figures);
      if (figures) {
        runEnded.push({
          ts: obj.ts,
          node: obj.node,
          number: obj.number,
          startedAt: isString(obj.startedAt) ? obj.startedAt : null,
          reason: obj.reason,
          figures,
          mailbox: isString(obj.mailbox) ? obj.mailbox : null,
        });
      }
    } else if (
      obj.event === "run-wake-unanswered" &&
      isString(obj.ts) &&
      isString(obj.node) &&
      isFiniteNumber(obj.number) &&
      isRunWakeUnansweredReason(obj.reason)
    ) {
      runWakeUnanswered.push({
        ts: obj.ts,
        node: obj.node,
        number: obj.number,
        reason: obj.reason,
        ...(isString(obj.detail) ? { detail: obj.detail } : {}),
      });
    }
  }
  return { runStarted, runEnded, runWakeUnanswered };
}

/** The number a node's next run takes: the `run-started` lines for it
 * in the readable journal, plus one. */
export function nextRunNumber(
  runStarted: readonly RunStartedLine[],
  nodeId: string,
): number {
  return runStarted.filter((r) => r.node === nodeId).length + 1;
}

/** The node's current run — its latest `run-started` line with no
 * matching `run-ended` for the same number — or undefined when none
 * has started, or the latest one has already ended. */
export function activeRun(
  runStarted: readonly RunStartedLine[],
  runEnded: readonly RunEndedLine[],
  nodeId: string,
): RunStartedLine | undefined {
  const starts = runStarted
    .filter((r) => r.node === nodeId)
    .sort((a, b) => a.number - b.number);
  const latest = starts[starts.length - 1];
  if (latest === undefined) return undefined;
  const ended = runEnded.some(
    (e) => e.node === nodeId && e.number === latest.number,
  );
  return ended ? undefined : latest;
}

/** Whether a `run-ended` line already stands for this node and run
 * number (P6-N010: "a second check opens none"). */
export function runAlreadyEnded(
  runEnded: readonly RunEndedLine[],
  nodeId: string,
  number: number,
): boolean {
  return runEnded.some((e) => e.node === nodeId && e.number === number);
}

/** The wake comments a run posted today (UTC calendar day of `now`),
 * the run's own share of the cap `watch.perDayCap` also bounds
 * (P6-N010, F8): a `run-ended` line carrying a mailbox with no
 * `run-wake-unanswered` for the same node and number. Summed with
 * `src/watch/ledger.ts`'s own `wakesPostedToday` wherever either kind
 * of wake is about to post, so the cap is shared in both directions. */
export function runWakesPostedToday(
  runEnded: readonly RunEndedLine[],
  runWakeUnanswered: readonly RunWakeUnansweredLine[],
  now: Date,
): number {
  const dayStart = now.toISOString().slice(0, 10);
  const unanswered = new Set(
    runWakeUnanswered.map((l) => `${l.node}|${l.number}`),
  );
  return runEnded.filter(
    (e) =>
      e.mailbox !== null &&
      e.ts.slice(0, 10) === dayStart &&
      !unanswered.has(`${e.node}|${e.number}`),
  ).length;
}
