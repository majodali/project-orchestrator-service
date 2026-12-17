/**
 * `service_ops_read` (node P2-N268; the specification of P2-N262, §7
 * to §10): the one read-only tool a diagnosis works through, over the
 * service's own log and its own stack and nothing else. Fixed
 * subjects, fixed patterns, fixed windows — the caller writes no
 * query of its own (specification §7) — and every cap and masking
 * rule §8 and §9 name, so one diagnosis cannot exhaust a request's
 * budget and nothing the service did not itself shape ever reaches a
 * reader verbatim.
 *
 * Pure logic only: no AWS SDK import, so this stays reachable from
 * `src/view/` the way `./killedRequests.ts` does (test/viewSource.test.ts,
 * V6/V17), though nothing there calls it today. `./opsReadTools.ts`
 * registers the MCP tool over this module; the AWS reads it drives
 * are `LogEventsClient` (`./killedRequests.ts`, already built for
 * node P2-N267) and `StackInfoClient` (`./stackInfo.ts`).
 */

import { isAbort, isAccessDenied } from "./awsErrorKind.js";
import { CHECK_TIME_MARGIN_MS, remainingBudgetMs } from "./checkBudget.js";
import type { LogEventsClient, RawLogEvent } from "./killedRequests.js";
import {
  WITHHELD_UNRECOGNISED_SHAPE,
  maskSecrets,
  parsePlatformLine,
} from "./platformLog.js";
import { GITHUB_CALL_FAMILIES } from "./requestScope.js";
import { readStackInfo } from "./stackInfo.js";
import type { StackInfoClient, StackReadResult } from "./stackInfo.js";

/** Specification §7's table: the patterns, by name, each a CloudWatch
 * Logs filter pattern the tool holds and the caller never writes. The
 * sixth, `github-calls` (node P2-N308, plan §6), selects the line
 * `./requestScope.ts`'s `logGithubCalls` writes. */
export const LOG_PATTERNS = {
  timeouts: '?"Status: timeout" ?"Task timed out"',
  errors: '{ $.event = "service-error" }',
  writes: '{ $.event = "write-step" }',
  "slow-writes": '{ $.event = "write-step" && $.ms > 5000 }',
  reports: '?"REPORT RequestId"',
  "github-calls": '{ $.event = "github-calls" }',
} as const;

export type LogPattern = keyof typeof LOG_PATTERNS;

const WINDOWS_MS = {
  "1h": 3_600_000,
  "6h": 21_600_000,
  "24h": 86_400_000,
} as const;

export type Window = keyof typeof WINDOWS_MS;

/** §7: "matched against … before it is used, so it cannot carry
 * filter syntax". */
const REQUEST_ID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** §8's "events in one answer" cap. */
const EVENTS_CAP = 200;
/** §8's "events in one answer" default for `log`, when `limit` is
 * absent. */
const DEFAULT_LOG_LIMIT = 50;
/** §8's "characters per event" cap. */
const EVENT_CHAR_CAP = 200;
/** §8's "characters in the answer" cap. */
const ANSWER_CHAR_CAP = 40_000;
/** §8's "milliseconds on AWS calls" cap, raised for `service_ops_read`
 * alone: the window walk (node P2-N308, specification §3, "The
 * budget") spends it by one answer's calls together, so §8's original
 * 3,000 ms — kept unchanged by `./killedRequests.ts` and
 * `./stackInfo.ts` for their own single calls — leaves little room
 * for a multi-slice walk to cover a `24h` window. D766 (2026-12-17)
 * raises this one to 10,000 ms, the errors page's render left at
 * 3,000 ms. */
const AWS_CALL_CAP_MS = 10_000;
/** The window slice a `log` or `request` read walks newest first
 * (node P2-N308, specification §3). A `1h` window is exactly one
 * slice, so today's single-call bounds still hold for it. */
const SLICE_MS = 3_600_000;

export interface LogArgs {
  readonly subject: "log";
  readonly pattern: LogPattern;
  readonly window: Window;
  readonly limit: number;
}

export interface RequestArgs {
  readonly subject: "request";
  readonly requestId: string;
  /** Specification §4: optional, default `24h`, walked exactly as
   * `log` walks it. */
  readonly window: Window;
}

export interface StackArgs {
  readonly subject: "stack";
}

export type OpsReadArgs = LogArgs | RequestArgs | StackArgs;

export type ValidationResult =
  | { readonly ok: true; readonly args: OpsReadArgs }
  | { readonly ok: false; readonly message: string };

const KNOWN_ARG_KEYS = ["subject", "pattern", "window", "limit", "requestId"];
const SUBJECTS = ["log", "request", "stack"] as const;

function quoted(values: readonly string[]): string {
  return values.map((v) => `"${v}"`).join(", ");
}

function validateWindow(
  windowRaw: unknown,
): { ok: true; window: Window } | { ok: false; message: string } {
  const w = windowRaw ?? "24h";
  if (typeof w !== "string" || !(w in WINDOWS_MS)) {
    return {
      ok: false,
      message: `refused: window must be one of ${quoted(
        Object.keys(WINDOWS_MS),
      )}; got ${JSON.stringify(windowRaw ?? null)}.`,
    };
  }
  return { ok: true, window: w as Window };
}

/**
 * Validates one call's raw arguments against specification §7's seven
 * refusal cases, each named so the caller — and the test that covers
 * it — knows which one fired:
 *
 * 1. an argument the schema does not name;
 * 2. `subject` absent or outside `log`, `request`, `stack`;
 * 3. `pattern` absent (subject `log`) or unknown;
 * 4. `pattern` given with subject `stack` or `request`;
 * 5. `window` given and outside `1h`, `6h`, `24h` — for `log` or
 *    `request` (node P2-N308, specification §4: the window check now
 *    sits ahead of the subject-specific branch, shared by both);
 * 6. `requestId` absent (subject `request`) or not matching §7's UUID
 *    pattern;
 * 7. `requestId` given with subject `log` or `stack`.
 */
export function validateOpsReadArgs(
  raw: Record<string, unknown>,
): ValidationResult {
  for (const key of Object.keys(raw)) {
    if (!KNOWN_ARG_KEYS.includes(key)) {
      return {
        ok: false,
        message:
          `refused: "${key}" is not an argument service_ops_read takes; ` +
          `it takes ${quoted(KNOWN_ARG_KEYS)}.`,
      };
    }
  }

  const subject = raw.subject;
  if (typeof subject !== "string" || !SUBJECTS.includes(subject as never)) {
    return {
      ok: false,
      message:
        `refused: subject must be one of ${quoted(SUBJECTS)}; got ` +
        `${JSON.stringify(subject ?? null)}.`,
    };
  }

  if (subject === "stack") {
    if (raw.pattern !== undefined) {
      return {
        ok: false,
        message:
          'refused: pattern may only be given with subject "log", not "stack".',
      };
    }
    if (raw.requestId !== undefined) {
      return {
        ok: false,
        message:
          'refused: requestId may only be given with subject "request", not "stack".',
      };
    }
    // `window` is not one of specification §7's seven named refusal
    // cases for any subject but the pattern/requestId cross-subject
    // ones above; given with "stack" it is simply unused, the same as
    // `limit` is for "stack" and "request" (specification §9).
    return { ok: true, args: { subject: "stack" } };
  }

  // subject is "log" or "request": the window check sits ahead of
  // either's own checks, so a window outside the three is refused by
  // name for both (specification §4).
  const windowResult = validateWindow(raw.window);
  if (!windowResult.ok) return windowResult;
  const window = windowResult.window;

  if (subject === "log") {
    if (raw.requestId !== undefined) {
      return {
        ok: false,
        message:
          'refused: requestId may only be given with subject "request", not "log".',
      };
    }
    const pattern = raw.pattern;
    if (pattern === undefined) {
      return {
        ok: false,
        message: `refused: pattern is required for subject "log"; one of ${quoted(
          Object.keys(LOG_PATTERNS),
        )}.`,
      };
    }
    if (
      typeof pattern !== "string" ||
      !Object.keys(LOG_PATTERNS).includes(pattern)
    ) {
      return {
        ok: false,
        message:
          `refused: pattern must be one of ${quoted(Object.keys(LOG_PATTERNS))}; ` +
          `got ${JSON.stringify(pattern)}.`,
      };
    }
    const limitRaw = raw.limit ?? DEFAULT_LOG_LIMIT;
    const limit =
      typeof limitRaw === "number" && Number.isFinite(limitRaw)
        ? Math.max(1, Math.min(EVENTS_CAP, Math.floor(limitRaw)))
        : DEFAULT_LOG_LIMIT;
    return {
      ok: true,
      args: {
        subject: "log",
        pattern: pattern as LogPattern,
        window,
        limit,
      },
    };
  }

  // subject === "request"
  if (raw.pattern !== undefined) {
    return {
      ok: false,
      message:
        'refused: pattern may only be given with subject "log", not "request".',
    };
  }
  const requestId = raw.requestId;
  if (typeof requestId !== "string" || !REQUEST_ID_RE.test(requestId)) {
    return {
      ok: false,
      message:
        'refused: requestId is required for subject "request" and must match ' +
        `${REQUEST_ID_RE}; got ${JSON.stringify(requestId ?? null)}.`,
    };
  }
  return { ok: true, args: { subject: "request", requestId, window } };
}

export interface OpsLogLine {
  readonly ts: string;
  readonly text: string;
}

/** Specification §2: the two reasons a reader can do nothing about. A
 * spent budget is no longer one of them (node P2-N308) — it answers
 * `ok: true`, `complete: false` instead. */
export type LogReadFailure = {
  readonly ok: false;
  readonly reason: "no-permission" | "refused";
};

export interface LogReadOk {
  readonly ok: true;
  readonly events: readonly OpsLogLine[];
  /** Specification §2: whether the walk read every slice of the
   * window to exhaustion. `true` with no `events` means the log holds
   * nothing matching in that window — the node's own point. */
  readonly complete: boolean;
  /** Only when `complete` is false: the part of the window the walk
   * actually covered. */
  readonly searched?: { readonly from: string; readonly to: string };
  /** Only when `complete` is false: why the walk stopped short. */
  readonly stoppedBecause?: "out-of-budget" | "limit-reached";
  /** True when more events matched than this answer carries, because
   * either the events-cap or the answer's own character cap cut some
   * — the cap table's "the answer says how many were cut", answered
   * here as a flag plus `cutForAnswerCap` rather than a promised exact
   * total CloudWatch's own paging never gives in one bounded call. */
  readonly moreAvailable: boolean;
  readonly cutForAnswerCap: number;
}

export type LogReadResult = LogReadOk | LogReadFailure;

/** Specification §5's table: `write-step` and `service-error` keep
 * the §2 envelope's twelve keys; `github-calls` (node P2-N308) keeps a
 * different set, §6's shaped line. */
const ENVELOPE_EVENTS = new Set([
  "write-step",
  "service-error",
  "github-calls",
]);
/** The §2 envelope's own keys — the only ones ever kept from a
 * `write-step` or `service-error` line (specification §9's first
 * allowlisted shape, §5's table). */
const ENVELOPE_KEYS = [
  "event",
  "requestId",
  "project",
  "place",
  "step",
  "ms",
  "sha",
  "node",
  "task",
  "deferred",
  "class",
  "message",
] as const;

function isAdmittedEvent(value: unknown): value is string {
  return typeof value === "string" && ENVELOPE_EVENTS.has(value);
}

/** Parses one JSON object out of `text`: the whole text, failing that
 * the span from the first `{` to the last `}` (specification §5's two
 * attempts). */
function parseOuterObject(text: string): Record<string, unknown> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start === -1 || end === -1 || end <= start) return null;
    try {
      parsed = JSON.parse(text.slice(start, end + 1));
    } catch {
      return null;
    }
  }
  return typeof parsed === "object" && parsed !== null
    ? (parsed as Record<string, unknown>)
    : null;
}

/** Specification §6: `github-calls` keeps `place`, `notBilled` and
 * only the non-zero families, in `GITHUB_CALL_FAMILIES` order — never
 * `requestId`, `project` or `event`. */
function selectGithubCallsKeys(
  obj: Record<string, unknown>,
): Record<string, unknown> {
  const kept: Record<string, unknown> = { place: obj.place ?? null };
  if (typeof obj.notBilled === "number") kept.notBilled = obj.notBilled;
  for (const family of GITHUB_CALL_FAMILIES) {
    const value = obj[family];
    if (typeof value === "number" && value !== 0) kept[family] = value;
  }
  return kept;
}

function selectEnvelopeKeys(
  obj: Record<string, unknown>,
): Record<string, unknown> {
  if (obj.event === "github-calls") return selectGithubCallsKeys(obj);
  const kept: Record<string, unknown> = {};
  for (const key of ENVELOPE_KEYS) {
    if (key in obj) kept[key] = obj[key];
  }
  return kept;
}

/**
 * Finds the service's own object inside `message` rather than
 * requiring `message` to be one (specification §5): the whole
 * message, then the `{`-to-`}` span; and, when what that parsed is an
 * object whose own `event` is not admitted and whose `message` is a
 * string, that string, by the same two attempts — one unwrap, never a
 * second. A `service-error` or `write-step` line never reaches the
 * unwrap, because its own `event` is admitted and answers first.
 * Answers the outer parse too, so `shapeLogEvent` can try the platform
 * parse on the same unwrapped string before the raw message.
 */
function tryParseEnvelope(message: string): {
  readonly envelope: Record<string, unknown> | null;
  readonly outer: Record<string, unknown> | null;
} {
  const outer = parseOuterObject(message);
  if (outer && isAdmittedEvent(outer.event)) {
    return { envelope: selectEnvelopeKeys(outer), outer };
  }
  if (outer && typeof outer.message === "string") {
    const inner = parseOuterObject(outer.message);
    if (inner && isAdmittedEvent(inner.event)) {
      return { envelope: selectEnvelopeKeys(inner), outer };
    }
  }
  return { envelope: null, outer };
}

function capEventText(text: string): string {
  if (text.length <= EVENT_CHAR_CAP) return text;
  return `${text.slice(0, EVENT_CHAR_CAP - 1)}…`;
}

/** The allowlist of shapes (specification §9): an event reaches an
 * answer only as the service's own JSON envelope, a recognised
 * platform line, or `WITHHELD_UNRECOGNISED_SHAPE` — nothing the
 * service did not itself shape is ever shown verbatim. Every value
 * that survives is masked (`maskSecrets`) before the 200-character
 * cap is applied. The same one unwrap `tryParseEnvelope` tries serves
 * the platform parse (specification §5): when no envelope is found
 * and the outer message parsed to an object with a string `message`,
 * `parsePlatformLine` is tried on that string before the raw message. */
export function shapeLogEvent(raw: RawLogEvent): OpsLogLine {
  const ts = new Date(raw.timestamp ?? Date.now()).toISOString();
  const message = raw.message ?? "";
  const { envelope, outer } = tryParseEnvelope(message);
  if (envelope) {
    return { ts, text: capEventText(maskSecrets(JSON.stringify(envelope))) };
  }
  const innerMessage =
    outer && typeof outer.message === "string" ? outer.message : null;
  const platform =
    (innerMessage && parsePlatformLine(innerMessage)) ??
    parsePlatformLine(message);
  if (platform) {
    const shaped = {
      kind: platform.kind,
      requestId: platform.requestId,
      durationMs: platform.durationMs,
      billedDurationMs: platform.billedDurationMs,
      memorySizeMb: platform.memorySizeMb,
      maxMemoryUsedMb: platform.maxMemoryUsedMb,
      status: platform.status,
      logStream: raw.logStreamName ? maskSecrets(raw.logStreamName) : null,
    };
    return { ts, text: capEventText(maskSecrets(JSON.stringify(shaped))) };
  }
  return { ts, text: WITHHELD_UNRECOGNISED_SHAPE };
}

/** Caps the whole answer at §8's "characters in the answer": cut at
 * an event boundary (never mid-event), counting how many whole events
 * were dropped to stay under it. */
function capAnswerChars(events: readonly OpsLogLine[]): {
  kept: readonly OpsLogLine[];
  cut: number;
} {
  let total = 0;
  const kept: OpsLogLine[] = [];
  for (const event of events) {
    const size = event.ts.length + event.text.length;
    if (total + size > ANSWER_CHAR_CAP) break;
    total += size;
    kept.push(event);
  }
  return { kept, cut: events.length - kept.length };
}

function classify(err: unknown): LogReadFailure {
  if (isAccessDenied(err)) return { ok: false, reason: "no-permission" };
  return { ok: false, reason: "refused" };
}

interface WalkOutcome {
  /** Newest first, across the whole window, already truncated to
   * `limit`. */
  readonly events: readonly RawLogEvent[];
  readonly complete: boolean;
  readonly searched?: { readonly from: string; readonly to: string };
  readonly stoppedBecause?: "out-of-budget" | "limit-reached";
}

/**
 * The walk (node P2-N308, specification §3): consumes the window in
 * one-hour slices, newest first, paging each slice by `nextToken`
 * until the slice has no more, its own collected events pass the
 * events cap, or the shared budget runs out. One `AbortController`,
 * armed once, is the only clock — the walk checks `signal.aborted`
 * before every call, and an `AbortError` from a call in flight stops
 * it. Events already found are always answered, never discarded.
 *
 * Within a slice, `FilterLogEvents` answers ascending; each slice's
 * collected events are reversed and appended, so the running sequence
 * is newest first across the whole window. Appending stops at `limit`,
 * taking the newest of the slice that overflows it.
 */
async function walkWindow(
  client: LogEventsClient,
  logGroupName: string,
  filterPattern: string,
  windowMs: number,
  limit: number,
  pageSize: number,
  now: () => number,
  getRemainingTimeMs: () => number,
): Promise<WalkOutcome> {
  const endTime = now();
  const windowStart = endTime - windowMs;
  const budgetMs = Math.min(
    AWS_CALL_CAP_MS,
    remainingBudgetMs(getRemainingTimeMs, CHECK_TIME_MARGIN_MS),
  );
  if (budgetMs <= 0) {
    const iso = new Date(endTime).toISOString();
    return {
      events: [],
      complete: false,
      searched: { from: iso, to: iso },
      stoppedBecause: "out-of-budget",
    };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), budgetMs);
  try {
    const numSlices = Math.ceil(windowMs / SLICE_MS);
    let coveredFrom = endTime;
    const collected: RawLogEvent[] = [];
    let stoppedBecause: "out-of-budget" | "limit-reached" | undefined;

    for (let k = 0; k < numSlices; k++) {
      const sliceEnd = endTime - k * SLICE_MS;
      const sliceStart = Math.max(windowStart, endTime - (k + 1) * SLICE_MS);
      let sliceEventsAscending: RawLogEvent[] = [];
      let sliceAborted = false;
      let nextToken: string | undefined;
      do {
        if (controller.signal.aborted) {
          sliceAborted = true;
          break;
        }
        let page;
        try {
          page = await client.filterLogEvents({
            logGroupName,
            filterPattern,
            startTime: sliceStart,
            endTime: sliceEnd,
            limit: pageSize,
            abortSignal: controller.signal,
            nextToken,
          });
        } catch (err) {
          if (isAbort(err)) {
            sliceAborted = true;
            break;
          }
          throw err;
        }
        sliceEventsAscending = sliceEventsAscending.concat(page.events);
        nextToken = page.nextToken;
        // The events cap, per slice: enough to answer any requested
        // limit (<= EVENTS_CAP) already, so no point paging further.
        if (sliceEventsAscending.length > EVENTS_CAP) break;
      } while (nextToken);

      const sliceNewestFirst = [...sliceEventsAscending].reverse();
      const room = limit - collected.length;
      const truncated = sliceNewestFirst.length > room;
      collected.push(
        ...(truncated ? sliceNewestFirst.slice(0, room) : sliceNewestFirst),
      );

      if (sliceAborted) {
        stoppedBecause = "out-of-budget";
        break;
      }
      if (truncated) {
        stoppedBecause = "limit-reached";
        break;
      }
      coveredFrom = sliceStart;
    }

    const complete = stoppedBecause === undefined;
    return {
      events: collected,
      complete,
      ...(complete
        ? {}
        : {
            searched: {
              from: new Date(coveredFrom).toISOString(),
              to: new Date(endTime).toISOString(),
            },
            stoppedBecause,
          }),
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The `log` subject's own read: the walk, over the one named pattern,
 * newest first, capped at `limit` (itself clamped to 200 at
 * validation).
 */
export async function readLogEvents(
  client: LogEventsClient,
  logGroupName: string,
  pattern: LogPattern,
  windowMs: number,
  limit: number,
  now: () => number,
  getRemainingTimeMs: () => number,
): Promise<LogReadResult> {
  try {
    const walk = await walkWindow(
      client,
      logGroupName,
      LOG_PATTERNS[pattern],
      windowMs,
      limit,
      Math.min(limit + 1, EVENTS_CAP + 1),
      now,
      getRemainingTimeMs,
    );
    const { kept, cut } = capAnswerChars(walk.events.map(shapeLogEvent));
    return {
      ok: true,
      events: kept,
      complete: walk.complete,
      ...(walk.searched ? { searched: walk.searched } : {}),
      ...(walk.stoppedBecause ? { stoppedBecause: walk.stoppedBecause } : {}),
      moreAvailable: walk.stoppedBecause === "limit-reached" || cut > 0,
      cutForAnswerCap: cut,
    };
  } catch (err) {
    return classify(err);
  }
}

/**
 * The `request` subject's own read: the walk, over a quoted filter
 * term naming this one request identifier — safe because
 * `validateOpsReadArgs` has already matched it against §7's UUID
 * pattern, so it carries no filter syntax of its own — then reversed
 * once more to answer oldest first (specification §7 of the parent).
 */
export async function readRequestEvents(
  client: LogEventsClient,
  logGroupName: string,
  requestId: string,
  windowMs: number,
  now: () => number,
  getRemainingTimeMs: () => number,
): Promise<LogReadResult> {
  try {
    const walk = await walkWindow(
      client,
      logGroupName,
      `"${requestId}"`,
      windowMs,
      EVENTS_CAP,
      EVENTS_CAP + 1,
      now,
      getRemainingTimeMs,
    );
    const oldestFirst = [...walk.events].reverse();
    const { kept, cut } = capAnswerChars(oldestFirst.map(shapeLogEvent));
    return {
      ok: true,
      events: kept,
      complete: walk.complete,
      ...(walk.searched ? { searched: walk.searched } : {}),
      ...(walk.stoppedBecause ? { stoppedBecause: walk.stoppedBecause } : {}),
      moreAvailable: walk.stoppedBecause === "limit-reached" || cut > 0,
      cutForAnswerCap: cut,
    };
  } catch (err) {
    return classify(err);
  }
}

export interface OpsReadDeps {
  readonly logEventsClient?: LogEventsClient;
  readonly logGroupName?: string;
  readonly stackClient?: StackInfoClient;
  readonly stackName?: string;
  readonly functionName?: string;
  readonly now?: () => number;
  readonly getRemainingTimeMs?: () => number;
}

export type ServiceOpsReadAnswer =
  | ({
      readonly subject: "log";
      readonly pattern: LogPattern;
      readonly window: Window;
    } & LogReadResult)
  | ({
      readonly subject: "request";
      readonly requestId: string;
    } & LogReadResult)
  | ({ readonly subject: "stack" } & StackReadResult);

const UNBOUNDED = () => Number.POSITIVE_INFINITY;

/** Dispatches one already-validated call. Never throws: every AWS
 * failure this reaches is classified into the same three reasons
 * `./killedRequests.ts` and `./stackInfo.ts` already answer with. */
export async function serviceOpsRead(
  args: OpsReadArgs,
  deps: OpsReadDeps = {},
): Promise<ServiceOpsReadAnswer> {
  const now = deps.now ?? (() => Date.now());
  const getRemainingTimeMs = deps.getRemainingTimeMs ?? UNBOUNDED;

  if (args.subject === "stack") {
    const result = await readStackInfo(
      deps.stackClient ?? {
        describeStack: () => Promise.reject(new Error("no stack client")),
        describeStackEvents: () => Promise.reject(new Error("no stack client")),
        getFunctionConfiguration: () =>
          Promise.reject(new Error("no stack client")),
        getAlias: () => Promise.reject(new Error("no stack client")),
      },
      deps.stackName,
      deps.functionName,
      getRemainingTimeMs,
    );
    return { subject: "stack", ...result };
  }

  const logGroupName = deps.logGroupName;
  const client = deps.logEventsClient;
  if (!logGroupName || !client) {
    const failure: LogReadFailure = { ok: false, reason: "refused" };
    return args.subject === "log"
      ? {
          subject: "log",
          pattern: args.pattern,
          window: args.window,
          ...failure,
        }
      : { subject: "request", requestId: args.requestId, ...failure };
  }

  if (args.subject === "log") {
    const result = await readLogEvents(
      client,
      logGroupName,
      args.pattern,
      WINDOWS_MS[args.window],
      args.limit,
      now,
      getRemainingTimeMs,
    );
    return {
      subject: "log",
      pattern: args.pattern,
      window: args.window,
      ...result,
    };
  }

  const result = await readRequestEvents(
    client,
    logGroupName,
    args.requestId,
    WINDOWS_MS[args.window],
    now,
    getRemainingTimeMs,
  );
  return { subject: "request", requestId: args.requestId, ...result };
}
