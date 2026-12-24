/**
 * A request killed at its limit, read from the function's own log
 * group as the errors page renders (node P2-N262, the plan's §2 and
 * §4; the specification's §6; node P2-N267). A request killed at 29
 * seconds (`Timeout: 29`, `template.yaml`) writes no line of its own,
 * so the page filters the platform's own `Status: timeout` and `Task
 * timed out` lines over the last 24 hours instead of reading the
 * journal.
 *
 * The read walks its window through `walkWindow`
 * (`./logWindowWalk.ts`), the same walk `service_ops_read`'s own log
 * read walks with (node P2-N315), so a window page's own `nextToken`
 * is followed rather than discarded. `./logWindowWalk.ts` also holds
 * the three seam types this module re-exports, so today's importers
 * are unchanged: `LogEventsClient` is the seam, the same pattern
 * `CommitReader` and `GitWriter` give the rest of the service
 * (`src/planRegister/`), and `VersionTable`/`HeldStateItem` give the
 * held state (`src/heldState/heldStateStore.ts`). No AWS SDK import
 * reaches this module, so it stays reachable from `src/view/`
 * (test/viewSource.test.ts, V6/V17). The one implementation that
 * calls CloudWatch Logs (`./cloudWatchLogEventsClient.ts`) is built
 * only outside `src/view/`, in `src/httpApp.ts`, exactly as
 * `getDefaultHeldStateWriter` is. How an AWS error is classified
 * (`isAccessDenied`, `isAbort`) lives in `./awsErrorKind.ts`, shared
 * with node P2-N268's own read of the stack and function
 * (`./stackInfo.ts`) rather than repeated there.
 */

import { isAccessDenied } from "./awsErrorKind.js";
import { EVENTS_CAP, walkWindow } from "./logWindowWalk.js";
import type { LogEventsClient, RawLogEvent } from "./logWindowWalk.js";
import { maskSecrets, parsePlatformLine } from "./platformLog.js";

export type {
  RawLogEvent,
  LogEventsPage,
  LogEventsClient,
} from "./logWindowWalk.js";

/** The `timeouts` pattern (specification §7's table): matches either
 * the runtime's own kill message or the `REPORT` line's own
 * `Status: timeout`, so either line a killed request leaves behind is
 * found. */
export const TIMEOUTS_FILTER_PATTERN = '?"Status: timeout" ?"Task timed out"';

/** How far back the read reaches (specification §8, "how far back"). */
const WINDOW_MS = 24 * 60 * 60 * 1000;

/** Specification §8's "milliseconds on AWS calls" cap: 3,000 (D766),
 * unchanged by node P2-N315 — the walk's own budget check weighs it
 * against the request's own remaining time, less the margin every
 * post-commit check already leaves. The slice length and the
 * per-slice events cap are `./logWindowWalk.ts`'s own, shared with
 * `service_ops_read`; only this cap differs between the two readers.
 * The two character caps (§8's "characters per event" and "characters
 * in the answer") bound a raw-text answer; nothing here ever puts a
 * raw event's text in front of a reader — only the four fields
 * `KilledRequestEntry` names, each already bounded by its own shape (a
 * UUID, a number, a masked log stream name) — so those two caps hold
 * vacuously for this read. */
const AWS_CALL_CAP_MS = 3000;

export interface KilledRequestEntry {
  readonly ts: string;
  readonly requestId: string | null;
  readonly durationMs: number | null;
  readonly memoryUsedMb: number | null;
  readonly logStream: string | null;
}

export type KilledRequestsResult =
  | {
      readonly ok: true;
      readonly entries: readonly KilledRequestEntry[];
      /** Node P2-N315: every slice of the 24 hours was read to
       * exhaustion. `true` with no entries means the log holds none in
       * the window — the node's own point. */
      readonly complete: boolean;
      /** Only when `complete` is false: the part of the window the
       * walk actually covered. */
      readonly searched?: { readonly from: string; readonly to: string };
      /** Only when `complete` is false: why the walk stopped short. */
      readonly stoppedBecause?: "out-of-budget" | "limit-reached";
    }
  | {
      readonly ok: false;
      /** Which of the two the page names: the execution role lacks
       * the permission, or the read was refused for some other reason
       * (including no log group configured, outside Lambda). A spent
       * budget is no longer one of them (node P2-N315): it answers
       * `ok: true`, `complete: false` instead, with whatever it
       * already found. */
      readonly reason: "no-permission" | "refused";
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
 * budget so a slow read degrades the page, never the request. A spent
 * budget, or the events cap, stops the walk short rather than
 * discarding what it already found (node P2-N315): see
 * `KilledRequestsResult`'s `complete` field.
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
  try {
    const walk = await walkWindow({
      client,
      logGroupName,
      filterPattern: TIMEOUTS_FILTER_PATTERN,
      windowMs: WINDOW_MS,
      limit: EVENTS_CAP,
      pageSize: EVENTS_CAP + 1,
      budgetCapMs: AWS_CALL_CAP_MS,
      now,
      getRemainingTimeMs,
    });
    return {
      ok: true,
      entries: buildEntries(walk.events),
      complete: walk.complete,
      ...(walk.searched ? { searched: walk.searched } : {}),
      ...(walk.stoppedBecause ? { stoppedBecause: walk.stoppedBecause } : {}),
    };
  } catch (err) {
    if (isAccessDenied(err)) return { ok: false, reason: "no-permission" };
    return { ok: false, reason: "refused" };
  }
}
