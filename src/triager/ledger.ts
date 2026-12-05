/**
 * The triager's own journal lines (P5-N044): `triager-fired`, mirroring
 * `src/fire/ledger.ts`'s `fired`/`fire-429`/`fire-no-session` for its
 * one scheduled task rather than one per role and repository. Parsing
 * only, no I/O: `src/triager/run.ts` reads the file and hands its text
 * here.
 */

import type { TriagerEvent } from "./settings.js";

function isString(value: unknown): value is string {
  return typeof value === "string";
}

function isTriagerEventArray(value: unknown): value is TriagerEvent[] {
  return Array.isArray(value) && value.every((v) => typeof v === "string");
}

export interface TriagerFiredLine {
  readonly ts: string;
  readonly events: readonly TriagerEvent[];
  /** The scheduled task's `trig_` identifier. */
  readonly task: string;
  /** The session whose write this fire followed, or null when none
   * was given — never the session the fire goes on to create. */
  readonly session: string | null;
}

export interface Triager429Line {
  readonly ts: string;
  readonly task: string;
  /** The ISO timestamp the endpoint's `Retry-After` resolves to. */
  readonly retryAfter: string;
}

/** Written when a fire's call failed with something other than a 429,
 * or answered 2xx with no session identifier — mirrors `src/fire/
 * ledger.ts`'s `FireNoSessionLine`. */
export interface TriagerNoSessionLine {
  readonly ts: string;
  readonly task: string;
  readonly reason: "call-failed" | "no-session-id";
  readonly status: number | null;
  readonly detail: string;
}

/** Written once per task `src/triager/decide.ts`'s `tasksGoneQuiet`
 * names (P2-N211, criterion 2): the plan task (never the triager's own
 * scheduled task, unlike every other line here), its node and step,
 * the session that opened it, and how many minutes it had gone
 * unwritten. Read back by both the per-task re-raise suppression
 * (`lastTaskQuietRaisedTimestamps`) and the view's own quiet badge
 * (`latestTaskQuietRaised`). */
export interface TaskQuietRaisedLine {
  readonly ts: string;
  readonly task: string;
  readonly node: string;
  readonly step: string;
  readonly session: string | null;
  readonly minutesQuiet: number;
}

export interface ParsedTriagerJournal {
  readonly fired: readonly TriagerFiredLine[];
  readonly fire429: readonly Triager429Line[];
  readonly noSession: readonly TriagerNoSessionLine[];
  readonly taskQuietRaised: readonly TaskQuietRaisedLine[];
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

/** Parses every triager line of a journal's text. A line that is not
 * JSON, or JSON missing a field its shape needs, is skipped rather
 * than thrown on — the service reads what it itself wrote, but still
 * as data, not trusted blindly (mirrors `src/fire/ledger.ts`'s
 * `parseJournal`). */
export function parseTriagerJournal(text: string): ParsedTriagerJournal {
  const fired: TriagerFiredLine[] = [];
  const fire429: Triager429Line[] = [];
  const noSession: TriagerNoSessionLine[] = [];
  const taskQuietRaised: TaskQuietRaisedLine[] = [];
  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    if (line === "") continue;
    const obj = parseLine(line);
    if (obj === null) continue;
    if (
      obj.event === "triager-fired" &&
      isString(obj.ts) &&
      isString(obj.task) &&
      isTriagerEventArray(obj.events)
    ) {
      fired.push({
        ts: obj.ts,
        events: obj.events,
        task: obj.task,
        session: isString(obj.session) ? obj.session : null,
      });
    } else if (
      obj.event === "triager-429" &&
      isString(obj.ts) &&
      isString(obj.task) &&
      isString(obj.retryAfter)
    ) {
      fire429.push({ ts: obj.ts, task: obj.task, retryAfter: obj.retryAfter });
    } else if (
      obj.event === "triager-no-session" &&
      isString(obj.ts) &&
      isString(obj.task) &&
      (obj.reason === "call-failed" || obj.reason === "no-session-id") &&
      (obj.status === null || typeof obj.status === "number") &&
      isString(obj.detail)
    ) {
      noSession.push({
        ts: obj.ts,
        task: obj.task,
        reason: obj.reason,
        status: obj.status,
        detail: obj.detail,
      });
    } else if (
      obj.event === "task-quiet-raised" &&
      isString(obj.ts) &&
      isString(obj.task) &&
      isString(obj.node) &&
      isString(obj.step) &&
      typeof obj.minutesQuiet === "number"
    ) {
      taskQuietRaised.push({
        ts: obj.ts,
        task: obj.task,
        node: obj.node,
        step: obj.step,
        session: isString(obj.session) ? obj.session : null,
        minutesQuiet: obj.minutesQuiet,
      });
    }
  }
  return { fired, fire429, noSession, taskQuietRaised };
}

/** Each task's latest `task-quiet-raised` timestamp (P2-N211,
 * criterion 2's re-raise rule): the write path's `taskQuiet` detector
 * and `task_check_quiet` both pass this back into `tasksGoneQuiet` so
 * a task already raised recently is skipped. */
export function lastTaskQuietRaisedTimestamps(
  lines: readonly TaskQuietRaisedLine[],
): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of lines) {
    const current = out.get(line.task);
    if (current === undefined || line.ts > current) {
      out.set(line.task, line.ts);
    }
  }
  return out;
}

/** Each task's latest `task-quiet-raised` line, whole (P2-N211,
 * criterion 3): the view's own join, against each task's latest write,
 * to decide whether the badge still stands (`src/view/quietTasks.ts`). */
export function latestTaskQuietRaised(
  lines: readonly TaskQuietRaisedLine[],
): Map<string, TaskQuietRaisedLine> {
  const out = new Map<string, TaskQuietRaisedLine>();
  for (const line of lines) {
    const current = out.get(line.task);
    if (current === undefined || line.ts > current.ts) {
      out.set(line.task, line);
    }
  }
  return out;
}

/** The latest `triager-fired` line's timestamp, or null when none has
 * fired yet (the suppression window's own starting point). */
export function lastTriagerFireTimestamp(
  fired: readonly TriagerFiredLine[],
): string | null {
  let latest: string | null = null;
  for (const f of fired) {
    if (latest === null || f.ts > latest) latest = f.ts;
  }
  return latest;
}

/** How many `triager-fired` lines fall within the 24 hours before
 * `now` (the daily cap, counted the same rolling way the fire tier's
 * own caps are in `src/fire/decide.ts`). */
export function triagerFiresInLastDay(
  fired: readonly TriagerFiredLine[],
  now: Date,
): number {
  const dayAgo = new Date(now.getTime() - 24 * 3600_000).toISOString();
  return fired.filter((f) => f.ts > dayAgo).length;
}

/** Whether `event` named any `triager-fired` line within the 24 hours
 * before `now` (P5-N052, criterion 4's own cap, separate from and
 * narrower than the batch's shared daily cap: a general event this
 * narrow may fire at most once a day, whatever the rest of the batch
 * does). */
export function eventFiredInLastDay(
  fired: readonly TriagerFiredLine[],
  now: Date,
  event: TriagerEvent,
): boolean {
  const dayAgo = new Date(now.getTime() - 24 * 3600_000).toISOString();
  return fired.some((f) => f.ts > dayAgo && f.events.includes(event));
}

/** The latest `Retry-After` deadline recorded for the triager's task,
 * across every `triager-429` line, or undefined when none stands. */
export function triagerRetryAfter(
  fire429: readonly Triager429Line[],
  trig: string,
): string | undefined {
  let latest: string | undefined;
  for (const line of fire429) {
    if (line.task !== trig) continue;
    if (latest === undefined || line.retryAfter > latest) {
      latest = line.retryAfter;
    }
  }
  return latest;
}
