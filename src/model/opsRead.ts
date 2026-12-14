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
import { readStackInfo } from "./stackInfo.js";
import type { StackInfoClient, StackReadResult } from "./stackInfo.js";

/** Specification §7's table: the patterns, by name, each a CloudWatch
 * Logs filter pattern the tool holds and the caller never writes. */
export const LOG_PATTERNS = {
  timeouts: '?"Status: timeout" ?"Task timed out"',
  errors: '{ $.event = "service-error" }',
  writes: '{ $.event = "write-step" }',
  "slow-writes": '{ $.event = "write-step" && $.ms > 5000 }',
  reports: '?"REPORT RequestId"',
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
/** §8's "milliseconds on AWS calls" cap, the same one
 * `./killedRequests.ts` and `./stackInfo.ts` apply to their own
 * calls. */
const AWS_CALL_CAP_MS = 3000;

export interface LogArgs {
  readonly subject: "log";
  readonly pattern: LogPattern;
  readonly window: Window;
  readonly limit: number;
}

export interface RequestArgs {
  readonly subject: "request";
  readonly requestId: string;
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

/**
 * Validates one call's raw arguments against specification §7's seven
 * refusal cases, each named so the caller — and the test that covers
 * it — knows which one fired:
 *
 * 1. an argument the schema does not name;
 * 2. `subject` absent or outside `log`, `request`, `stack`;
 * 3. `pattern` absent (subject `log`) or unknown;
 * 4. `pattern` given with subject `stack` or `request`;
 * 5. `window` given and outside `1h`, `6h`, `24h`;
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
    const windowRaw = raw.window ?? "24h";
    if (typeof windowRaw !== "string" || !(windowRaw in WINDOWS_MS)) {
      return {
        ok: false,
        message: `refused: window must be one of ${quoted(
          Object.keys(WINDOWS_MS),
        )}; got ${JSON.stringify(raw.window ?? null)}.`,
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
        window: windowRaw as Window,
        limit,
      },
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
    // `limit` is for "stack" and "request".
    return { ok: true, args: { subject: "stack" } };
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
  return { ok: true, args: { subject: "request", requestId } };
}

export interface OpsLogLine {
  readonly ts: string;
  readonly text: string;
}

export type LogReadFailure = {
  readonly ok: false;
  readonly reason: "no-permission" | "refused" | "out-of-budget";
};

export interface LogReadOk {
  readonly ok: true;
  readonly events: readonly OpsLogLine[];
  /** True when more events matched than this answer carries, because
   * either the events-cap or the answer's own character cap cut some
   * — the cap table's "the answer says how many were cut", answered
   * here as a flag plus `cutEvents`/`cutChars` rather than a promised
   * exact total CloudWatch's own paging never gives in one bounded
   * call (see the comment on `readLogEvents`). */
  readonly moreAvailable: boolean;
  readonly cutForAnswerCap: number;
}

export type LogReadResult = LogReadOk | LogReadFailure;

const ENVELOPE_EVENTS = new Set(["write-step", "service-error"]);
/** The §2 envelope's own keys — the only ones ever kept from the
 * service's own JSON line (specification §9's first allowlisted
 * shape). */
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

/** The Lambda Node.js runtime's own prefix on every `console.log` /
 * `console.error` line in Text log format — the default, since
 * `template.yaml` sets no `LoggingConfig`: the ISO timestamp, the
 * request identifier and the level, each tab-separated, ahead of the
 * line the code itself wrote (`./writeLog.ts`'s `console.log(JSON.stringify(...))`).
 * A real CloudWatch read carries it; a platform line (`START`, `END`,
 * `REPORT`, the runtime's own timeout message, `./platformLog.ts`) is
 * the runtime's own output, never the console wrapper's, so it never
 * carries this prefix and this strip never touches it. Stripping
 * tolerates the prefix's absence, since every existing test builds
 * `message` as the bare envelope line. */
const RUNTIME_TEXT_LOG_PREFIX_RE =
  /^\S+\t\S+\t(?:INFO|WARN|ERROR|DEBUG|TRACE)\t/;

function stripRuntimeTextLogPrefix(message: string): string {
  const m = RUNTIME_TEXT_LOG_PREFIX_RE.exec(message);
  return m ? message.slice(m[0].length) : message;
}

function tryParseEnvelope(message: string): Record<string, unknown> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripRuntimeTextLogPrefix(message));
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const obj = parsed as Record<string, unknown>;
  if (typeof obj.event !== "string" || !ENVELOPE_EVENTS.has(obj.event)) {
    return null;
  }
  const kept: Record<string, unknown> = {};
  for (const key of ENVELOPE_KEYS) {
    if (key in obj) kept[key] = obj[key];
  }
  return kept;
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
 * cap is applied. */
export function shapeLogEvent(raw: RawLogEvent): OpsLogLine {
  const ts = new Date(raw.timestamp ?? Date.now()).toISOString();
  const message = raw.message ?? "";
  const envelope = tryParseEnvelope(message);
  if (envelope) {
    return { ts, text: capEventText(maskSecrets(JSON.stringify(envelope))) };
  }
  const platform = parsePlatformLine(message);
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
  if (isAbort(err)) return { ok: false, reason: "out-of-budget" };
  if (isAccessDenied(err)) return { ok: false, reason: "no-permission" };
  return { ok: false, reason: "refused" };
}

/**
 * The `log` subject's own read: `FilterLogEvents`, the one named
 * pattern, over the requested window, capped at `limit` (itself
 * clamped to 200 at validation). One call, fetching `limit + 1` so an
 * extra match beyond the cap is detected without a second call.
 *
 * `FilterLogEvents` answers events in ascending time order; fetching
 * only up to the cap therefore finds the *oldest* matches in the
 * window first, not the newest, once matches exceed the cap — the
 * same ordering `./killedRequests.ts` reads without needing to
 * reverse it, because it indexes by request identifier rather than
 * displaying events in order. For "newest first" (specification §7)
 * this reverses what the one call returned: exactly newest-first when
 * every match fits in the window's one fetch (the common case for
 * this service's own, modest log volume), and the newest of the
 * *oldest* `limit` matches when it does not — a known degradation
 * under that one condition, not a second, costlier call to fix it
 * (Logs Insights is deliberately excluded, the plan's §3).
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
  const budgetMs = Math.min(
    AWS_CALL_CAP_MS,
    remainingBudgetMs(getRemainingTimeMs, CHECK_TIME_MARGIN_MS),
  );
  if (budgetMs <= 0) return { ok: false, reason: "out-of-budget" };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), budgetMs);
  try {
    const endTime = now();
    const fetched = await client.filterLogEvents({
      logGroupName,
      filterPattern: LOG_PATTERNS[pattern],
      startTime: endTime - windowMs,
      endTime,
      limit: Math.min(limit + 1, EVENTS_CAP + 1),
      abortSignal: controller.signal,
    });
    const moreFromCap = fetched.length > limit;
    const withinCap = fetched.slice(0, limit);
    const newestFirst = [...withinCap].reverse().map(shapeLogEvent);
    const { kept, cut } = capAnswerChars(newestFirst);
    return {
      ok: true,
      events: kept,
      moreAvailable: moreFromCap || cut > 0,
      cutForAnswerCap: cut,
    };
  } catch (err) {
    return classify(err);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The `request` subject's own read: every event naming this one
 * request identifier, oldest first — the order `FilterLogEvents`
 * already answers in, so nothing here reverses it. The identifier is
 * matched as a quoted filter-pattern term, safe because
 * `validateOpsReadArgs` has already matched it against §7's UUID
 * pattern, so it carries no filter syntax of its own.
 */
export async function readRequestEvents(
  client: LogEventsClient,
  logGroupName: string,
  requestId: string,
  windowMs: number,
  now: () => number,
  getRemainingTimeMs: () => number,
): Promise<LogReadResult> {
  const budgetMs = Math.min(
    AWS_CALL_CAP_MS,
    remainingBudgetMs(getRemainingTimeMs, CHECK_TIME_MARGIN_MS),
  );
  if (budgetMs <= 0) return { ok: false, reason: "out-of-budget" };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), budgetMs);
  try {
    const endTime = now();
    const fetched = await client.filterLogEvents({
      logGroupName,
      filterPattern: `"${requestId}"`,
      startTime: endTime - windowMs,
      endTime,
      limit: EVENTS_CAP + 1,
      abortSignal: controller.signal,
    });
    const moreFromCap = fetched.length > EVENTS_CAP;
    const withinCap = fetched.slice(0, EVENTS_CAP);
    const oldestFirst = withinCap.map(shapeLogEvent);
    const { kept, cut } = capAnswerChars(oldestFirst);
    return {
      ok: true,
      events: kept,
      moreAvailable: moreFromCap || cut > 0,
      cutForAnswerCap: cut,
    };
  } catch (err) {
    return classify(err);
  } finally {
    clearTimeout(timer);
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
    WINDOWS_MS["24h"],
    now,
    getRemainingTimeMs,
  );
  return { subject: "request", requestId: args.requestId, ...result };
}
