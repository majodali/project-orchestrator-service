/**
 * The window walk shared by the two readers of the function's own log
 * group (node P2-N315; node P2-N308, specification §3): CloudWatch
 * Logs' `FilterLogEvents` searches a window from its oldest end and
 * bounds its own search per call, so a call may answer no events and
 * still answer a token — read to exhaustion only by following it. The
 * walk consumes its window in one-hour slices, newest first, paging
 * each slice by `nextToken` until the slice has no more, its own
 * collected events pass the events cap, or the shared budget runs
 * out. One `AbortController`, armed once, is the only clock; events
 * already found are always answered, never discarded on a spent
 * budget.
 *
 * Holds the seam both readers call through (`LogEventsClient`) and its
 * three shapes, so `service_ops_read`'s own read
 * (`./opsRead.ts`) and the errors page's read of a request killed at
 * its limit (`./killedRequests.ts`) import one implementation rather
 * than two. No AWS SDK import, so this stays reachable from
 * `src/view/` (test/viewSource.test.ts, V6/V17); the one
 * implementation that calls CloudWatch Logs
 * (`./cloudWatchLogEventsClient.ts`) is built only outside
 * `src/view/`, in `src/httpApp.ts`.
 */

import { isAbort } from "./awsErrorKind.js";
import { CHECK_TIME_MARGIN_MS, remainingBudgetMs } from "./checkBudget.js";

/** One matching event, as CloudWatch Logs' own `FilterLogEvents`
 * answers it — only the three fields either reader reads. */
export interface RawLogEvent {
  readonly timestamp?: number;
  readonly message?: string;
  readonly logStreamName?: string;
}

/** One page of `FilterLogEvents`: its events, and the token to pass
 * back for the next page — absent once the call's own window has no
 * more to answer ("the seam"). */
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

/** The window slice either reader walks newest first. A `1h` window
 * is exactly one slice, so a single-slice window still takes one
 * call. */
export const SLICE_MS = 3_600_000;

/** The per-slice events cap: enough to answer any requested `limit`
 * already, so no point paging a slice further once past it. A
 * caller's own `limit` must stay at or below this: above it, a
 * slice's own paging could stop before the slice is exhausted while
 * `coveredFrom` still advanced past it (node P2-N315, specification
 * §8's first finding). */
export const EVENTS_CAP = 200;

/** One walk's request: the client and window to walk, and the two
 * numbers that differ between the two readers — `budgetCapMs` and
 * `limit`/`pageSize` — alongside the slice length and the per-slice
 * cap, which stay one value, shared, above. */
export interface WalkRequest {
  readonly client: LogEventsClient;
  readonly logGroupName: string;
  readonly filterPattern: string;
  readonly windowMs: number;
  /** The caller's own answer limit. Must not exceed `EVENTS_CAP`: see
   * this module's own doc comment on `EVENTS_CAP`. */
  readonly limit: number;
  readonly pageSize: number;
  readonly budgetCapMs: number;
  readonly now: () => number;
  readonly getRemainingTimeMs: () => number;
}

export interface WalkOutcome {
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
export async function walkWindow(req: WalkRequest): Promise<WalkOutcome> {
  const {
    client,
    logGroupName,
    filterPattern,
    windowMs,
    limit,
    pageSize,
    budgetCapMs,
    now,
    getRemainingTimeMs,
  } = req;
  const endTime = now();
  const windowStart = endTime - windowMs;
  const budgetMs = Math.min(
    budgetCapMs,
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
