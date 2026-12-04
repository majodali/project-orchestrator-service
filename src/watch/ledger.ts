/**
 * The watch tier's own journal lines, `orchestration/journal/
 * YYYY-MM.jsonl` (P5-N043, "The records"): `mailbox-registered`,
 * `watch-set`, `watch-cancelled` and `watch-fired`, parsed the way
 * `src/fire/ledger.ts` parses its own lines — the live set derived by
 * replay, so nothing is added to a node's own record (P2-N081).
 */

import {
  WATCH_FIRED_WINDOW_HOURS,
  WATCH_ID,
  watchConditionSchema,
  type WatchCondition,
} from "./schema.js";

export interface MailboxRegisteredLine {
  readonly ts: string;
  readonly sessionBody: string;
  readonly mailbox: string;
}

export interface WatchSetLine {
  readonly ts: string;
  readonly id: string;
  readonly node: string;
  readonly condition: WatchCondition;
  readonly session: string;
  readonly sessionBody: string;
  readonly mailbox: string;
  readonly reason: string;
  readonly expiresAt: string;
  readonly repeating: boolean;
}

export interface WatchCancelledLine {
  readonly ts: string;
  readonly id: string;
  readonly session: string;
}

export interface WatchFiredLine {
  readonly ts: string;
  readonly id: string;
  readonly node: string;
  readonly mailbox: string;
  readonly cause: string;
}

export type WatchUnansweredReason = "refused" | "cap" | "expired";

export interface WatchUnansweredLine {
  readonly ts: string;
  readonly id: string;
  readonly reason: WatchUnansweredReason;
  readonly detail?: string;
}

export interface ParsedWatchJournal {
  readonly mailboxRegistered: readonly MailboxRegisteredLine[];
  readonly watchSet: readonly WatchSetLine[];
  readonly watchCancelled: readonly WatchCancelledLine[];
  readonly watchFired: readonly WatchFiredLine[];
  readonly watchUnanswered: readonly WatchUnansweredLine[];
}

function isString(value: unknown): value is string {
  return typeof value === "string";
}

function isBoolean(value: unknown): value is boolean {
  return typeof value === "boolean";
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

/** Parses every watch-tier line of a journal's text. A line that is
 * not JSON, or JSON missing a field its shape needs, or whose
 * `condition` does not parse against `watchConditionSchema`, is
 * skipped rather than thrown on — the service reads what it itself
 * wrote, but still as data, not trusted blindly (mirrors
 * `src/fire/ledger.ts`'s `parseJournal`). */
export function parseWatchJournal(text: string): ParsedWatchJournal {
  const mailboxRegistered: MailboxRegisteredLine[] = [];
  const watchSet: WatchSetLine[] = [];
  const watchCancelled: WatchCancelledLine[] = [];
  const watchFired: WatchFiredLine[] = [];
  const watchUnanswered: WatchUnansweredLine[] = [];

  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    if (line === "") continue;
    const obj = parseLine(line);
    if (obj === null) continue;

    if (
      obj.event === "mailbox-registered" &&
      isString(obj.ts) &&
      isString(obj.sessionBody) &&
      isString(obj.mailbox)
    ) {
      mailboxRegistered.push({
        ts: obj.ts,
        sessionBody: obj.sessionBody,
        mailbox: obj.mailbox,
      });
    } else if (
      obj.event === "watch-set" &&
      isString(obj.ts) &&
      isString(obj.id) &&
      WATCH_ID.test(obj.id) &&
      isString(obj.node) &&
      isString(obj.session) &&
      isString(obj.sessionBody) &&
      isString(obj.mailbox) &&
      isString(obj.reason) &&
      isString(obj.expiresAt) &&
      isBoolean(obj.repeating)
    ) {
      const parsedCondition = watchConditionSchema.safeParse(obj.condition);
      if (parsedCondition.success) {
        watchSet.push({
          ts: obj.ts,
          id: obj.id,
          node: obj.node,
          condition: parsedCondition.data,
          session: obj.session,
          sessionBody: obj.sessionBody,
          mailbox: obj.mailbox,
          reason: obj.reason,
          expiresAt: obj.expiresAt,
          repeating: obj.repeating,
        });
      }
    } else if (
      obj.event === "watch-cancelled" &&
      isString(obj.ts) &&
      isString(obj.id) &&
      isString(obj.session)
    ) {
      watchCancelled.push({ ts: obj.ts, id: obj.id, session: obj.session });
    } else if (
      obj.event === "watch-fired" &&
      isString(obj.ts) &&
      isString(obj.id) &&
      isString(obj.node) &&
      isString(obj.mailbox) &&
      isString(obj.cause)
    ) {
      watchFired.push({
        ts: obj.ts,
        id: obj.id,
        node: obj.node,
        mailbox: obj.mailbox,
        cause: obj.cause,
      });
    } else if (
      obj.event === "watch-unanswered" &&
      isString(obj.ts) &&
      isString(obj.id) &&
      (obj.reason === "refused" ||
        obj.reason === "cap" ||
        obj.reason === "expired")
    ) {
      watchUnanswered.push({
        ts: obj.ts,
        id: obj.id,
        reason: obj.reason,
        ...(isString(obj.detail) ? { detail: obj.detail } : {}),
      });
    }
  }
  return {
    mailboxRegistered,
    watchSet,
    watchCancelled,
    watchFired,
    watchUnanswered,
  };
}

const WATCH_NUMBER = /^WA-(\d+)$/;

/** The next watch identifier, `WA-` upward: one more than the
 * highest number any `watch-set` line in the journal has used, or
 * `WA-001` when none has. An identifier is never reused (invariant 1
 * of the plan model applies here too, by the same convention). */
export function nextWatchId(watchSet: readonly WatchSetLine[]): string {
  let highest = 0;
  for (const line of watchSet) {
    const m = WATCH_NUMBER.exec(line.id);
    if (m) highest = Math.max(highest, Number(m[1]));
  }
  return `WA-${String(highest + 1).padStart(3, "0")}`;
}

/** The mailbox currently registered for `sessionBody`: the latest
 * `mailbox-registered` line naming it, or null when none has
 * (specification, "The mailbox": "the service learns a mailbox from
 * the first `watch_set` of a session, keyed by session body"). */
export function registeredMailboxFor(
  mailboxRegistered: readonly MailboxRegisteredLine[],
  sessionBody: string,
): string | null {
  let latest: MailboxRegisteredLine | null = null;
  for (const line of mailboxRegistered) {
    if (line.sessionBody !== sessionBody) continue;
    if (latest === null || line.ts > latest.ts) latest = line;
  }
  return latest === null ? null : latest.mailbox;
}

/** The most recently registered mailbox, by any session (P5-N051,
 * criterion 3): the "Discuss with the assistant" button's own click
 * names no session, unlike `watch_set`'s caller, so this answers the
 * one mailbox that stands today rather than one keyed to a session
 * body. Null when no session has registered one. */
export function latestRegisteredMailbox(
  mailboxRegistered: readonly MailboxRegisteredLine[],
): string | null {
  let latest: MailboxRegisteredLine | null = null;
  for (const line of mailboxRegistered) {
    if (latest === null || line.ts > latest.ts) latest = line;
  }
  return latest === null ? null : latest.mailbox;
}

/** Every pull request currently registered as a mailbox, by any
 * session body: never a node's own pull request, never merged
 * (criterion 9). */
export function registeredMailboxes(
  mailboxRegistered: readonly MailboxRegisteredLine[],
): ReadonlySet<string> {
  const bySession = new Map<string, MailboxRegisteredLine>();
  for (const line of mailboxRegistered) {
    const current = bySession.get(line.sessionBody);
    if (current === undefined || line.ts > current.ts) {
      bySession.set(line.sessionBody, line);
    }
  }
  return new Set([...bySession.values()].map((l) => l.mailbox));
}

export interface LiveWatch {
  readonly id: string;
  readonly node: string;
  readonly condition: WatchCondition;
  readonly session: string;
  readonly sessionBody: string;
  readonly mailbox: string;
  readonly reason: string;
  readonly setAt: string;
  readonly expiresAt: string;
  readonly repeating: boolean;
}

function toLiveWatch(line: WatchSetLine): LiveWatch {
  return {
    id: line.id,
    node: line.node,
    condition: line.condition,
    session: line.session,
    sessionBody: line.sessionBody,
    mailbox: line.mailbox,
    reason: line.reason,
    setAt: line.ts,
    expiresAt: line.expiresAt,
    repeating: line.repeating,
  };
}

/** The live watches at `now`: set, not cancelled, not expired, and —
 * unless `repeating` — not already fired (specification, "The
 * records": "a watch is spent on its first fire unless repeating").
 * The latest `watch-set` line for an identifier wins, though an
 * identifier is in practice set once and never reset. */
export function liveWatches(
  parsed: ParsedWatchJournal,
  now: Date,
): LiveWatch[] {
  const byId = new Map<string, WatchSetLine>();
  for (const line of parsed.watchSet) byId.set(line.id, line);
  const cancelled = new Set(parsed.watchCancelled.map((l) => l.id));
  const firedIds = new Set(parsed.watchFired.map((l) => l.id));
  const nowIso = now.toISOString();
  const out: LiveWatch[] = [];
  for (const line of byId.values()) {
    if (cancelled.has(line.id)) continue;
    if (line.expiresAt <= nowIso) continue;
    if (firedIds.has(line.id) && !line.repeating) continue;
    out.push(toLiveWatch(line));
  }
  return out;
}

/** The live watches of one node (the write path matches against
 * these only — "the live watches on the node a write touched",
 * specification §1). */
export function liveWatchesForNode(
  parsed: ParsedWatchJournal,
  nodeId: string,
  now: Date,
): LiveWatch[] {
  return liveWatches(parsed, now).filter((w) => w.node === nodeId);
}

/** One session body's own live watches (`watch_list`, criterion 7). */
export function liveWatchesForSession(
  parsed: ParsedWatchJournal,
  sessionBody: string,
  now: Date,
): LiveWatch[] {
  return liveWatches(parsed, now).filter((w) => w.sessionBody === sessionBody);
}

export interface FiredWatch {
  readonly id: string;
  readonly node: string;
  readonly condition: WatchCondition;
  readonly reason: string;
  readonly setAt: string;
  readonly expiresAt: string;
  readonly cause: string;
  readonly firedAt: string;
}

/** Every watch fired within `WATCH_FIRED_WINDOW_HOURS` of `now`,
 * joined back to its own `watch-set` line for the fields a
 * `watch_list` answer needs (criterion 7). A fired line with no
 * matching `watch-set` line (never written by this service) is
 * skipped. */
export function recentlyFired(
  parsed: ParsedWatchJournal,
  now: Date,
): FiredWatch[] {
  const byId = new Map<string, WatchSetLine>();
  for (const line of parsed.watchSet) byId.set(line.id, line);
  const windowStart = new Date(
    now.getTime() - WATCH_FIRED_WINDOW_HOURS * 3600_000,
  ).toISOString();
  const out: FiredWatch[] = [];
  for (const fired of parsed.watchFired) {
    if (fired.ts <= windowStart) continue;
    const set = byId.get(fired.id);
    if (set === undefined) continue;
    out.push({
      id: set.id,
      node: set.node,
      condition: set.condition,
      reason: set.reason,
      setAt: set.ts,
      expiresAt: set.expiresAt,
      cause: fired.cause,
      firedAt: fired.ts,
    });
  }
  return out;
}

/** One session body's own fired watches within the window
 * (`watch_list`, criterion 7). */
export function recentlyFiredForSession(
  parsed: ParsedWatchJournal,
  sessionBody: string,
  now: Date,
): FiredWatch[] {
  const bodies = new Map(parsed.watchSet.map((s) => [s.id, s.sessionBody]));
  return recentlyFired(parsed, now).filter(
    (f) => bodies.get(f.id) === sessionBody,
  );
}

/**
 * Fired watches past their expiry with no `watch-unanswered` line
 * already recorded for them (criterion 5, the second unanswered case:
 * "a watch whose session never calls `watch_list` before it
 * expires"). The service keeps no record of a `watch_list` call —
 * that tool only reads — so this is the one signal available: a
 * fire nothing later closed out, read whenever some other write next
 * runs the watch check (never a timer or a poll, P2-N048 criterion
 * 1). Skips a fired line with no matching `watch-set` line.
 */
export function expiredUnansweredFires(
  parsed: ParsedWatchJournal,
  now: Date,
): FiredWatch[] {
  const byId = new Map<string, WatchSetLine>();
  for (const line of parsed.watchSet) byId.set(line.id, line);
  const alreadyAnswered = new Set(parsed.watchUnanswered.map((l) => l.id));
  const nowIso = now.toISOString();
  const out: FiredWatch[] = [];
  for (const fired of parsed.watchFired) {
    if (alreadyAnswered.has(fired.id)) continue;
    const set = byId.get(fired.id);
    if (set === undefined) continue;
    if (set.expiresAt > nowIso) continue; // not expired yet
    out.push({
      id: set.id,
      node: set.node,
      condition: set.condition,
      reason: set.reason,
      setAt: set.ts,
      expiresAt: set.expiresAt,
      cause: fired.cause,
      firedAt: fired.ts,
    });
  }
  return out;
}

/** The wake comments posted today (UTC calendar day of `now`),
 * counted from `watch-fired` lines that were not themselves
 * cap-skipped (`watch.perDayCap`, criterion 5). A cap-skipped fire
 * still writes its `watch-fired` line (the watch is spent) but posts
 * no comment, so it is excluded here by checking for an immediate
 * "cap" unanswered line with the same id. */
export function wakesPostedToday(
  parsed: ParsedWatchJournal,
  now: Date,
): number {
  const dayStart = now.toISOString().slice(0, 10);
  const capSkipped = new Set(
    parsed.watchUnanswered.filter((l) => l.reason === "cap").map((l) => l.id),
  );
  return parsed.watchFired.filter(
    (f) => f.ts.slice(0, 10) === dayStart && !capSkipped.has(f.id),
  ).length;
}
