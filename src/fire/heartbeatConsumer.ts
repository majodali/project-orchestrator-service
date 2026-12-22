/**
 * The heartbeat's receive side (node P2-N293): one sleeping tick on
 * `HeldStateMirrorQueue`, run with no new write, so a fire check lost
 * to a killed or failed checks run is run again within sixteen
 * minutes rather than waiting for the next commit — the standstill
 * docs/plans/p2-n293-offered-steps-re-fired.md found on 2026-12-08,
 * ten commits that reached no fire check and nothing to re-run one
 * until a human wrote.
 *
 * One tick, in order (specification §3):
 * 1. An unparseable body, or one missing `owner` or `repo`: logged,
 *    reported as no failure, so SQS deletes it.
 * 2. Record the tick's time, before anything else — a tick killed
 *    inside the fire check must not look dead to the write path's own
 *    seed (`src/fire/heartbeatSeed.ts`), or every write would seed a
 *    duplicate.
 * 3. Below `LOW_ALLOWANCE_SHARE`: record the skip, no GitHub call,
 *    straight to sleeping.
 * 4. Otherwise: flush whatever the fire and triager checks left
 *    pending, then run the fire check at head — the same
 *    `runFireCheck` the checks run and the view call.
 * 5. A fire check that throws is recorded, never stops the sleep.
 * 6. Sleep: extend this message's own visibility, unless the receive
 *    count says to replace it instead, so it never reaches the
 *    dead-letter queue.
 */

import { logGithubCalls, runWithRequestScope } from "../model/requestScope.js";
import { logServiceError, recordServiceError } from "../model/writeLog.js";
import { flushPendingCheckSkips, recordSkippedCheck } from "./checkSkip.js";
import { isGithubAllowanceLow } from "../planRegister/defaultFetcher.js";
import { runFireCheck, type FireRuntime } from "./run.js";
import type { PostCommitChecksDeps } from "../model/postCommitChecks.js";
import type { HeartbeatQueueSender } from "./heartbeatQueue.js";
import type { HeartbeatRecordStore } from "../marker/s3Heartbeat.js";
import type { MirrorVisibility } from "../heldState/mirror.js";

/** One tick wakes every fifteen minutes (criterion 3): the stated
 * bound is one interval plus one invocation of the write whose fire
 * check it is replacing — sixteen minutes, with no write between. */
export const HEARTBEAT_INTERVAL_SECONDS = 900;

/** Against the queue's own `maxReceiveCount` of 5 (template.yaml): a
 * tick at this receive count or past it replaces the message rather
 * than risking the fifth receive and the dead-letter queue (criterion
 * 4). */
export const HEARTBEAT_REPLACE_AT_RECEIVE = 4;

/** Two intervals (criterion 5): a write whose last recorded tick is
 * older than this re-seeds the heartbeat. */
export const HEARTBEAT_STALE_AFTER_SECONDS = 2 * HEARTBEAT_INTERVAL_SECONDS;

/** Names the heartbeat on a `fired` line and in a fire check's own
 * `trigger.session`, beside `VIEW_SESSION`'s own use
 * (`src/view/routes.ts:1141`), so the line never claims a session
 * that does not exist. */
export const HEARTBEAT_SESSION = "the heartbeat";

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

export interface HeartbeatMessage {
  readonly owner: string;
  readonly repo: string;
}

/** `null` when the body does not parse, is not an object, or is
 * missing `owner` or `repo` — the same judgment `parseChecksMessage`
 * already makes for its own message (criterion 11): a retry cannot
 * fix either, so the caller logs and deletes rather than failing the
 * message. */
export function parseHeartbeatMessage(body: string): HeartbeatMessage | null {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const v = value as Record<string, unknown>;
  if (!isNonEmptyString(v.owner) || !isNonEmptyString(v.repo)) return null;
  return { owner: v.owner, repo: v.repo };
}

/** Whether an `aws:sqs` record's body is a heartbeat message
 * (`src/lambda.ts`'s own routing): parses and carries `kind:
 * "heartbeat"` — never more than that, tested ahead of
 * `isChecksMessageBody`, so neither a heartbeat nor a checks message
 * is ever mistaken for the other or for the mirror's own default. */
export function isHeartbeatMessageBody(body: string): boolean {
  try {
    const value = JSON.parse(body) as Record<string, unknown> | null;
    return (
      typeof value === "object" && value !== null && value.kind === "heartbeat"
    );
  } catch {
    return false;
  }
}

/** One queue delivery, however `src/lambda.ts`'s own event shape names
 * these fields. Unlike `ChecksRecord`, this carries `receiptHandle`:
 * sleeping needs it. */
export interface HeartbeatRecord {
  readonly messageId: string;
  readonly receiptHandle: string;
  readonly body: string;
  /** SQS's own `ApproximateReceiveCount`, 1 on the first delivery. */
  readonly receiveCount: number;
}

export interface HeartbeatBatchResult {
  readonly batchItemFailures: Array<{ itemIdentifier: string }>;
}

export interface HeartbeatRunDeps {
  /** One message's project dependencies — only the two fields a tick
   * needs, the same wiring a checks run already builds for a
   * message's own project (`src/checks/default.ts`'s
   * `defaultPostCommitChecksDeps`, or a test's fake). */
  depsFor: (
    project: { owner: string; repo: string },
    getRemainingTimeMs: () => number,
  ) => Pick<PostCommitChecksDeps, "store" | "fireRuntime">;
  queue: HeartbeatQueueSender;
  visibility: MirrorVisibility;
  /** `undefined` on a deployment with no bucket configured yet — the
   * tick still runs its fire check, it simply never records its own
   * time, the same "unconfigured is not an error" reading
   * `getDefaultVersionMarker` already gives. */
  recordStore: HeartbeatRecordStore | undefined;
  now: () => Date;
  getRemainingTimeMs: () => number;
  /** The Lambda context's own `awsRequestId`, the same fallback
   * `ChecksRunDeps` gives a caller outside a request. */
  requestId?: string;
}

function timestamp(now: () => Date): string {
  return now()
    .toISOString()
    .replace(/\.\d{3}Z$/, "Z");
}

/** The replacement-or-sleep step every path through one tick ends
 * with (criterion 4): below the receive count's own threshold, just
 * extend this message's visibility and report the batch item failure,
 * so SQS redelivers it one interval later; at or past it, send a
 * fresh heartbeat with its own deduplication id and report no
 * failure, so this message is deleted and the cycle continues from a
 * receive count of 1 — unless the replacement's own send fails, which
 * falls back to sleeping instead, so a failed send never ends the
 * chain and this message is never left for a fifth receive. */
async function replaceOrSleep(
  record: HeartbeatRecord,
  message: HeartbeatMessage,
  deps: HeartbeatRunDeps,
): Promise<boolean> {
  if (record.receiveCount >= HEARTBEAT_REPLACE_AT_RECEIVE) {
    const sent = await deps.queue.send({
      kind: "heartbeat",
      owner: message.owner,
      repo: message.repo,
    });
    if (sent) return true;
  }
  await deps.visibility.extend(
    record.receiptHandle,
    HEARTBEAT_INTERVAL_SECONDS,
  );
  return false;
}

async function processOneHeartbeat(
  record: HeartbeatRecord,
  deps: HeartbeatRunDeps,
): Promise<boolean> {
  const message = parseHeartbeatMessage(record.body);
  if (message === null) {
    logServiceError(
      "heartbeat-message",
      new Error("heartbeat message missing owner or repo; not retried"),
    );
    return true;
  }
  const project = `${message.owner}/${message.repo}`;
  const now = deps.now();

  // Recorded before the fire check runs (specification §3, step 2): a
  // tick killed inside the check must not look dead to the write
  // path's own seed, or every write would seed a duplicate heartbeat.
  if (deps.recordStore) {
    try {
      await deps.recordStore.write(
        message.owner,
        message.repo,
        timestamp(deps.now),
      );
    } catch (err) {
      logServiceError("heartbeat-record", err, { project });
    }
  }

  if (isGithubAllowanceLow()) {
    recordSkippedCheck("heartbeat", "github-rate-limit-low", now);
    return replaceOrSleep(record, message, deps);
  }

  const checksDeps = deps.depsFor(
    { owner: message.owner, repo: message.repo },
    deps.getRemainingTimeMs,
  );
  // `fireRuntime()` may throw or answer `undefined` (a misconfigured
  // deployment, no project resolved) — caught and logged only, never
  // journalled, the same reading every other check already gives this
  // (node P2-N266, criterion 1).
  let runtime: FireRuntime | undefined;
  try {
    runtime = checksDeps.fireRuntime();
  } catch (err) {
    logServiceError("heartbeat-fire-check-runtime", err, { project });
  }
  if (runtime) {
    try {
      await flushPendingCheckSkips(checksDeps.store());
      await runFireCheck(checksDeps.store(), runtime, {
        session: HEARTBEAT_SESSION,
      });
    } catch (err) {
      await recordServiceError(
        (msg, buildLine) =>
          checksDeps.store().appendJournalLine(msg, buildLine),
        "heartbeat-fire-check",
        err,
        { project },
      );
    }
  }

  return replaceOrSleep(record, message, deps);
}

/** Processes every record independently, each inside its own request
 * scope: `place: "heartbeat"`, so the GitHub calls one tick spends —
 * none, with nothing to fire, or the fire check's own — are counted
 * under their own place (P2-N289's per-request counter, criterion 7)
 * rather than folded into whatever else runs in the same invocation. */
export async function processHeartbeatBatch(
  records: readonly HeartbeatRecord[],
  deps: HeartbeatRunDeps,
): Promise<HeartbeatBatchResult> {
  const batchItemFailures: Array<{ itemIdentifier: string }> = [];
  for (const record of records) {
    const message = parseHeartbeatMessage(record.body);
    const ok = await runWithRequestScope(
      {
        requestId: deps.requestId ?? record.messageId,
        project: message ? `${message.owner}/${message.repo}` : null,
        place: "heartbeat",
      },
      async () => {
        const result = await processOneHeartbeat(record, deps);
        logGithubCalls();
        return result;
      },
    );
    if (!ok) batchItemFailures.push({ itemIdentifier: record.messageId });
  }
  return { batchItemFailures };
}
