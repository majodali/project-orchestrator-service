/**
 * A request killed at its limit, read from the function's own log
 * group as the errors page renders (node P2-N262, the plan's §2 and
 * §4; the specification's §6; this node, P2-N267). A request killed
 * at 29 seconds (`Timeout: 29`, `template.yaml`) writes no line of
 * its own, so the page filters the platform's own `Status: timeout`
 * and `Task timed out` lines over the last 24 hours instead of
 * reading the journal.
 *
 * `LogEventsClient` is the seam: the same pattern `CommitReader` and
 * `GitWriter` give the rest of the service (`src/planRegister/`), and
 * `VersionTable`/`HeldStateItem` give the held state
 * (`src/heldState/heldStateStore.ts`) — kept here, with no AWS SDK
 * import, so this stays reachable from `src/view/`
 * (test/viewSource.test.ts, V6/V17). The one implementation that
 * calls CloudWatch Logs (`./cloudWatchLogEventsClient.ts`) is built
 * only outside `src/view/`, in `src/httpApp.ts`, exactly as
 * `getDefaultHeldStateWriter` is. How an AWS error is classified
 * (`isAccessDenied`, `isAbort`) now lives in `./awsErrorKind.ts`,
 * shared with node P2-N268's own read of the stack and function
 * (`./stackInfo.ts`) rather than repeated there.
 */

import { isAbort, isAccessDenied } from "./awsErrorKind.js";
import { CHECK_TIME_MARGIN_MS, remainingBudgetMs } from "./checkBudget.js";
import { maskSecrets, parsePlatformLine } from "./platformLog.js";

/** One matching event, as CloudWatch Logs' own `FilterLogEvents`
 * answers it — only the three fields this module reads. */
export interface RawLogEvent {
  readonly timestamp?: number;
  readonly message?: string;
  readonly logStreamName?: string;
}

/** One page of `FilterLogEvents`: its events, and the token to pass
 * back for the next page — absent once the call's own window has no
 * more to answer (node P2-N308, specification §3, "the seam"). */
export interface LogEventsPage {
  readonly events: readonly RawLogEvent[];
  readonly nextToken?: string;
}

export interface LogEventsClient {
  filterLogEvents(args: {
    logGroupName: string;
    filterPattern: string;
    startTime: number;
    endTime: number;
    limit: number;
    abortSignal: AbortSignal;
    /** The previous call's own `nextToken`, to page within the same
     * call's window; absent on a call's first page. */
    nextToken?: string;
  }): Promise<LogEventsPage>;
}

/** The `timeouts` pattern (specification §7's table): matches either
 * the runtime's own kill message or the `REPORT` line's own
 * `Status: timeout`, so either line a killed request leaves behind is
 * found. */
export const TIMEOUTS_FILTER_PATTERN = '?"Status: timeout" ?"Task timed out"';

/** How far back the read reaches (specification §8, "how far back"). */
const WINDOW_MS = 24 * 60 * 60 * 1000;

/** Specification §8's "events in one answer" cap, clamped here rather
 * than left to the caller. */
const EVENTS_CAP = 200;

/** Specification §8's "milliseconds on AWS calls" cap: 3,000, or the
 * request's own remaining budget less the margin every post-commit
 * check already leaves, whichever is smaller. The two character caps
 * (§8's "characters per event" and "characters in the answer") bound
 * a raw-text answer; nothing here ever puts a raw event's text in
 * front of a reader — only the four fields `KilledRequestEntry` names,
 * each already bounded by its own shape (a UUID, a number, a masked
 * log stream name) — so those two caps hold vacuously for this read. */
const AWS_CALL_CAP_MS = 3000;

export interface KilledRequestEntry {
  readonly ts: string;
  readonly requestId: string | null;
  readonly durationMs: number | null;
  readonly memoryUsedMb: number | null;
  readonly logStream: string | null;
}

export type KilledRequestsResult =
  | { readonly ok: true; readonly entries: readonly KilledRequestEntry[] }
  | {
      readonly ok: false;
      /** Which of the three the page names (criterion 2): the
       * execution role lacks the permission, the read was refused for
       * some other reason (including no log group configured, outside
       * Lambda), or the request ran out of its own budget before the
       * read could finish, or even start. */
      readonly reason: "no-permission" | "refused" | "out-of-budget";
    };

/** One entry per request identifier: a `report` line (carrying every
 * field) replaces whatever the runtime's own kill message already put
 * there, since only `REPORT` names the duration, the memory used and
 * (this child's own test) the log stream alone. */
function buildEntries(events: readonly RawLogEvent[]): KilledRequestEntry[] {
  const byRequest = new Map<string, KilledRequestEntry>();
  for (const event of events) {
    if (!event.message) continue;
    const parsed = parsePlatformLine(event.message);
    if (!parsed || parsed.requestId === null) continue;
    const ts = new Date(event.timestamp ?? Date.now()).toISOString();
    const logStream = event.logStreamName
      ? maskSecrets(event.logStreamName)
      : null;
    const existing = byRequest.get(parsed.requestId);
    if (parsed.kind === "report" || !existing) {
      byRequest.set(parsed.requestId, {
        ts,
        requestId: parsed.requestId,
        durationMs: parsed.kind === "report" ? parsed.durationMs : null,
        memoryUsedMb: parsed.kind === "report" ? parsed.maxMemoryUsedMb : null,
        logStream,
      });
    }
  }
  return [...byRequest.values()];
}

/** Reads the function's own log group for a request killed at its
 * limit (specification §6), bounded by the request's own remaining
 * budget so a slow read degrades the page, never the request.
 * `logGroupName` is `undefined` outside Lambda (no
 * `AWS_LAMBDA_LOG_GROUP_NAME`, every test and `npm run dev`): answered
 * as `refused`, the same as any other reason the read cannot be made. */
export async function readKilledRequests(
  client: LogEventsClient,
  logGroupName: string | undefined,
  now: () => number,
  getRemainingTimeMs: () => number,
): Promise<KilledRequestsResult> {
  if (!logGroupName) return { ok: false, reason: "refused" };
  const budgetMs = Math.min(
    AWS_CALL_CAP_MS,
    remainingBudgetMs(getRemainingTimeMs, CHECK_TIME_MARGIN_MS),
  );
  if (budgetMs <= 0) return { ok: false, reason: "out-of-budget" };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), budgetMs);
  try {
    const endTime = now();
    // One call, its `nextToken` ignored (node P2-N308, specification
    // §3's "the seam": this read's own single-call shape is
    // unchanged, D767's default).
    const page = await client.filterLogEvents({
      logGroupName,
      filterPattern: TIMEOUTS_FILTER_PATTERN,
      startTime: endTime - WINDOW_MS,
      endTime,
      limit: EVENTS_CAP,
      abortSignal: controller.signal,
    });
    return { ok: true, entries: buildEntries(page.events) };
  } catch (err) {
    if (isAbort(err)) return { ok: false, reason: "out-of-budget" };
    if (isAccessDenied(err)) return { ok: false, reason: "no-permission" };
    return { ok: false, reason: "refused" };
  } finally {
    clearTimeout(timer);
  }
}
