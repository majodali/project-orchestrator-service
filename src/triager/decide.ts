/**
 * The triager decision (P5-N044, specification criteria 12 and 13):
 * pure, synchronous, no I/O — `src/triager/run.ts` reads the state,
 * the settings and the journal and hands them here, mirroring
 * `src/fire/decide.ts`'s own split.
 *
 * Two separate questions live here: *when* the service fires the
 * triager's own scheduled task (the six general events, suppressed
 * to at most one fire in `triager.minIntervalMinutes`), and *which*
 * open decisions the triager may close on its own (`mayClose`,
 * verified fresh each time rather than trusted from when a report was
 * first opened — the one kind D334 keeps, "acknowledging a fire
 * report whose session did open a task", can turn eligible later than
 * the report itself, once a task opens or a matching improves).
 */

import { candidates } from "../model/loop.js";
import type { State, Task } from "../model/schema.js";
import { ACKNOWLEDGE_ANSWER, REPORT_QUESTION_PREFIX } from "../fire/decide.js";
import { FAILED_PREFIX, UNREAD_PREFIX } from "../fire/run.js";
import {
  answeredFires,
  type FiredLine,
  type FiredSessionLine,
  type TaskOpenLine,
} from "../fire/ledger.js";
import {
  eventFiredInLastDay,
  triagerFiresInLastDay,
  triagerRetryAfter,
  type Triager429Line,
  type TriagerFiredLine,
} from "./ledger.js";
import type { TriagerEvent, TriagerSettings } from "./settings.js";

/** A decision opened, and still open, anywhere in the plan: the
 * broadest of the six — every other event is also one of these, but
 * named separately below so each is independently testable and
 * independently named in a fire's own record. */
function decisionsOpenForOwner(state: State): boolean {
  return state.decisions.some((d) => d.chosen === null);
}

/** A node whose most recent run of `verify` tasks shows two `blocked`
 * closes in a row with no `closed` between them: the rework loop has
 * now failed twice running. Tasks are read in their own open/close
 * order (`closed`, falling back to `opened` for one still open),
 * since the array itself carries no ordering guarantee. */
function secondFailedVerification(state: State): boolean {
  const byNode = new Map<string, Task[]>();
  for (const t of state.tasks) {
    if (t.step !== "verify") continue;
    const list = byNode.get(t.node);
    if (list) list.push(t);
    else byNode.set(t.node, [t]);
  }
  for (const tasks of byNode.values()) {
    const sorted = [...tasks].sort((a, b) =>
      (a.closed ?? a.opened ?? "").localeCompare(b.closed ?? b.opened ?? ""),
    );
    // The streak's own value at the end of the node's history, not at
    // any point along the way: a later `closed` resolves it even
    // after two `blocked` closes in a row (the test above the next
    // one it would have failed covers exactly this).
    let streak = 0;
    for (const t of sorted) {
      if (t.status === "blocked") streak += 1;
      else if (t.status === "closed") streak = 0;
    }
    if (streak >= 2) return true;
  }
  return false;
}

/** An open decision reporting a merge watch's own finding (P2-N080):
 * a failed post-merge check, or one left unread at the verdict bound
 * or the read cap. */
function postMergeCheckFailed(state: State): boolean {
  return state.decisions.some(
    (d) =>
      d.chosen === null &&
      (d.question.startsWith(FAILED_PREFIX) ||
        d.question.startsWith(UNREAD_PREFIX)),
  );
}

/** An open decision reporting the fire check's own too-many-attempts
 * anomaly (P2-N048, design 3): a node fired twice with nothing
 * claiming it. `no-task-configured` never opens a decision (logged
 * instead, `src/fire/run.ts`), so it is never a general event here. */
function fireReportOpen(state: State): boolean {
  const prefix = REPORT_QUESTION_PREFIX["too-many-attempts"];
  return state.decisions.some(
    (d) => d.chosen === null && d.question.startsWith(prefix),
  );
}

/** The plan still has work to do, nothing is on offer for any role,
 * and no task is open anywhere: the loop has stalled with nobody
 * claiming anything and nothing left for a fired session to claim
 * either. */
function workStalled(state: State): boolean {
  const remaining = state.nodes.some(
    (n) => n.stage !== "done" && n.stage !== "parked",
  );
  if (!remaining) return false;
  if (state.tasks.some((t) => t.status === "open")) return false;
  return candidates(state).length === 0;
}

/** What `highlightsStale` and `taskQuiet` each need beyond `state`
 * itself, read by `src/triager/run.ts` (I/O: a second commit's state
 * for `changedNodesSince`; the journal's own write and raise
 * timestamps for the quiet condition) and handed in here so this
 * module stays pure. Every other detector ignores a context it is
 * given. */
export interface TriagerDetectContext {
  readonly now: Date;
  readonly fired: readonly TriagerFiredLine[];
  /** Whether the plan's nodes have changed since `state.highlights`
   * was written. Undefined when there is no highlights record, or the
   * caller did not check. */
  readonly planChangedSinceHighlights?: boolean;
  /** The quiet-task condition's own minutes (`TriagerSettings.
   * quietMinutes`); undefined disables `taskQuiet` (P2-N211). */
  readonly quietMinutes?: number;
  /** Every open task's latest `state-written` line, keyed by task
   * (`src/fire/ledger.ts`'s `lastStateWriteTimestampsByTask`), read
   * over the whole journal — never one write's diff, since nothing is
   * written while a task sits quiet (mirrors `src/watch/decide.ts`'s
   * own `quiet` condition). A task absent here falls back to its own
   * `opened`. */
  readonly lastWriteByTask?: ReadonlyMap<string, string>;
  /** Each task's latest `task-quiet-raised` line's timestamp, keyed by
   * task (`src/triager/ledger.ts`'s `lastTaskQuietRaisedTimestamps`):
   * the per-task suppression `tasksGoneQuiet` re-raises past. */
  readonly taskQuietRaised?: ReadonlyMap<string, string>;
}

/** A task is raised again only once it is at least this many times
 * `quietMinutes` past its last raise (criterion 2's "a longer set
 * time"): a fixed multiplier, not a second setting, so there is
 * nothing new to ask the owner about. A task that writes in between
 * is never gated by this at all — its `lastWriteByTask` entry moves
 * past the raise, so `minutesQuiet` (measured from the new write)
 * drops back under `quietMinutes` and the task is skipped above this
 * check entirely. */
export const TASK_QUIET_RERAISE_MULTIPLIER = 2;

export interface QuietTask {
  readonly task: string;
  readonly node: string;
  readonly step: string;
  readonly session: string | null;
  readonly minutesQuiet: number;
}

/** Every open task gone quiet right now and due to be raised
 * (P2-N211, criteria 1 and 2): no write under it for `quietMinutes`,
 * and either never raised before or raised long enough ago
 * (`TASK_QUIET_RERAISE_MULTIPLIER` × `quietMinutes`). Shared by the
 * write path's `taskQuiet` detector below and by `task_check_quiet`
 * (`src/triager/run.ts`'s `runTaskQuietCheck`), the hourly-timer
 * evaluator this condition also needs (unlike the other six events,
 * nothing guarantees a write ever follows a task going quiet). */
export function tasksGoneQuiet(
  state: State,
  now: Date,
  lastWriteByTask: ReadonlyMap<string, string>,
  taskQuietRaised: ReadonlyMap<string, string>,
  quietMinutes: number,
): QuietTask[] {
  const out: QuietTask[] = [];
  for (const t of state.tasks) {
    if (t.status !== "open") continue;
    const lastWrite = lastWriteByTask.get(t.id) ?? t.opened ?? null;
    if (lastWrite === null) continue;
    const minutesQuiet =
      (now.getTime() - new Date(lastWrite).getTime()) / 60_000;
    if (minutesQuiet < quietMinutes) continue;

    const lastRaised = taskQuietRaised.get(t.id);
    if (lastRaised !== undefined) {
      const sinceRaise =
        (now.getTime() - new Date(lastRaised).getTime()) / 60_000;
      if (sinceRaise < quietMinutes * TASK_QUIET_RERAISE_MULTIPLIER) continue;
    }

    out.push({
      task: t.id,
      node: t.node,
      step: t.step,
      session: t.session,
      minutesQuiet: Math.round(minutesQuiet),
    });
  }
  return out;
}

/** The write path's own evaluator for `task-quiet` (P2-N211): true
 * when `tasksGoneQuiet` finds at least one. Absent context (no
 * `quietMinutes` or `lastWriteByTask` given) answers false rather than
 * throwing — `src/triager/run.ts` only supplies them once the
 * triager's settings are read and enabled. */
function taskQuiet(state: State, ctx?: TriagerDetectContext): boolean {
  if (ctx === undefined) return false;
  if (ctx.quietMinutes === undefined || ctx.lastWriteByTask === undefined) {
    return false;
  }
  return (
    tasksGoneQuiet(
      state,
      ctx.now,
      ctx.lastWriteByTask,
      ctx.taskQuietRaised ?? new Map(),
      ctx.quietMinutes,
    ).length > 0
  );
}

/** The highlights panel (P5-N052, criterion 4) gone stale — older than
 * 24 hours — while the plan has moved on since it was written, not
 * already reported inside the last day (the one event capped on its
 * own, narrower than the batch's shared `perDayCap`). */
function highlightsStale(state: State, ctx?: TriagerDetectContext): boolean {
  const h = state.highlights;
  if (!h || !ctx) return false;
  const ageMs = ctx.now.getTime() - Date.parse(h.at);
  if (!(ageMs > 24 * 3600_000)) return false;
  if (ctx.planChangedSinceHighlights !== true) return false;
  return !eventFiredInLastDay(ctx.fired, ctx.now, "highlights-stale");
}

const EVENT_DETECTORS: Readonly<
  Record<TriagerEvent, (state: State, ctx?: TriagerDetectContext) => boolean>
> = {
  "decision-opened": decisionsOpenForOwner,
  "second-failed-verification": secondFailedVerification,
  "post-merge-check-failed": postMergeCheckFailed,
  "fire-report": fireReportOpen,
  stalled: workStalled,
  "highlights-stale": highlightsStale,
  "task-quiet": taskQuiet,
};

/** Every event in `settings.events` currently true of `state`, in the
 * six's own fixed order — the batch a fire is about, named on its
 * `triager-fired` line. */
export function detectTriagerEvents(
  state: State,
  settings: TriagerSettings,
  ctx?: TriagerDetectContext,
): TriagerEvent[] {
  const enabled = new Set(settings.events);
  return Object.entries(EVENT_DETECTORS)
    .filter(
      ([event, detect]) =>
        enabled.has(event as TriagerEvent) && detect(state, ctx),
    )
    .map(([event]) => event as TriagerEvent);
}

export type TriagerFireSkipReason =
  | "disabled"
  | "no-task-configured"
  | "no-event"
  | "retry-after"
  | "suppressed"
  | "day-cap";

export type TriagerPlan =
  | { readonly fire: true; readonly events: readonly TriagerEvent[] }
  | { readonly fire: false; readonly reason: TriagerFireSkipReason };

/**
 * What to do about the triager's own fire, given the state a write
 * just produced, the settings and the journal's triager ledger lines
 * (specification criterion 12): fire once for the whole batch of
 * currently-true events, at most once in `minIntervalMinutes`,
 * never past the task's own 429 deadline or the daily cap. A
 * suppressed event is lost nowhere: the condition it names is still
 * true next time this runs — the very next write, or the hourly
 * Schedule trigger's own fire, neither of which this function knows
 * about or needs to.
 */
export function decideTriagerFire(
  state: State,
  settings: TriagerSettings,
  fired: readonly TriagerFiredLine[],
  fire429: readonly Triager429Line[],
  now: Date,
  planChangedSinceHighlights?: boolean,
  lastWriteByTask?: ReadonlyMap<string, string>,
  taskQuietRaised?: ReadonlyMap<string, string>,
): TriagerPlan {
  if (!settings.enabled) return { fire: false, reason: "disabled" };
  if (settings.task === null) {
    return { fire: false, reason: "no-task-configured" };
  }

  const events = detectTriagerEvents(state, settings, {
    now,
    fired,
    planChangedSinceHighlights,
    quietMinutes: settings.quietMinutes,
    lastWriteByTask,
    taskQuietRaised,
  });
  if (events.length === 0) return { fire: false, reason: "no-event" };

  const retryAfter = triagerRetryAfter(fire429, settings.task.trig);
  if (retryAfter !== undefined && retryAfter > now.toISOString()) {
    return { fire: false, reason: "retry-after" };
  }

  const lastFired = fired.reduce<string | null>(
    (latest, f) => (latest === null || f.ts > latest ? f.ts : latest),
    null,
  );
  if (lastFired !== null) {
    const minutesSince =
      (now.getTime() - new Date(lastFired).getTime()) / 60_000;
    if (minutesSince < settings.minIntervalMinutes) {
      return { fire: false, reason: "suppressed" };
    }
  }

  if (triagerFiresInLastDay(fired, now) >= settings.perDayCap) {
    return { fire: false, reason: "day-cap" };
  }

  return { fire: true, events };
}

/** The one kind D334 keeps on `mayClose`: a too-many-attempts fire
 * report whose fires have since been answered — a task opened for
 * the node after all, just not in time to stop the report, or not
 * matched as such until a later fix (P2-N113, design 3). Named for
 * `triager.mayClose` entries and for the triager's own record of what
 * it closed and why. */
export const FIRE_REPORT_ANSWERED_KIND = "fire-report-answered";

/** `question`'s own detail, parsed back out of a too-many-attempts
 * report (`src/fire/run.ts`'s `reportToOwner`: `${prefix}: ${detail}.`),
 * or null when `question` is not one of those. */
function tooManyAttemptsDetail(question: string): string | null {
  const prefix = REPORT_QUESTION_PREFIX["too-many-attempts"];
  if (!question.startsWith(`${prefix}: `)) return null;
  const rest = question.slice(prefix.length + 2);
  return rest.endsWith(".") ? rest.slice(0, -1) : rest;
}

const BARE_ATTEMPT_DETAIL = /^(\S+) (\S+) has been fired twice/;

/** Whether the too-many-attempts report `question` describes is now
 * answered: at least one of the `node`/`step` pair's `fired` lines
 * is, by a fresh `answeredFires` computation over the journal as it
 * stands *now*, matched to a task a session opened — whether that
 * happened after the report, or the match itself only resolves today.
 * Returns false for any question that is not a too-many-attempts
 * report, so a caller may try this against any open decision. */
export function tooManyAttemptsNowAnswered(
  question: string,
  fired: readonly FiredLine[],
  firedSession: readonly FiredSessionLine[],
  taskOpens: readonly TaskOpenLine[],
): boolean {
  const detail = tooManyAttemptsDetail(question);
  if (detail === null) return false;
  const m = BARE_ATTEMPT_DETAIL.exec(detail);
  if (!m) return false;
  const [, nodeId, step] = m;
  const answered = answeredFires(firedSession, taskOpens);
  return fired.some(
    (f) =>
      f.node === nodeId &&
      f.step === step &&
      answered.has(`${f.ts}|${f.node}|${f.step}|${f.task}`),
  );
}

export interface MayCloseJournal {
  readonly fired: readonly FiredLine[];
  readonly firedSession: readonly FiredSessionLine[];
  readonly taskOpens: readonly TaskOpenLine[];
}

/**
 * The one answer a `mayClose`-authorized close may record for
 * `question`, or null when no kind on `mayClose` applies — either
 * because the question matches none of them, or because the kind it
 * matches does not (yet) verify. The only kind today
 * (`FIRE_REPORT_ANSWERED_KIND`) authorizes only `ACKNOWLEDGE_ANSWER`:
 * closing a too-many-attempts report any other way is the owner's,
 * never automatic.
 */
export function mayCloseAuthorizedAnswer(
  question: string,
  mayClose: readonly string[],
  journal: MayCloseJournal,
): string | null {
  if (!mayClose.includes(FIRE_REPORT_ANSWERED_KIND)) return null;
  if (
    !tooManyAttemptsNowAnswered(
      question,
      journal.fired,
      journal.firedSession,
      journal.taskOpens,
    )
  ) {
    return null;
  }
  return ACKNOWLEDGE_ANSWER;
}
