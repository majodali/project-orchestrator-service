/**
 * The checks queue's receive side (node P2-N276, criteria 4-7): a
 * **checks run**, one SQS delivery of a `kind: "checks"` message
 * (`src/checks/queue.ts`'s own send), resuming the pending
 * `checks-deferred` backlog before running the four checks for its
 * own message's sha — `src/model/postCommitChecks.ts`'s own
 * `resumePending` and `runFor`, the same functions the in-request
 * fallback calls, so neither path can drift from the other.
 *
 * Out of time (receives one to four): no `checks-deferred` line, no
 * visibility backoff — just a batch item failure, so SQS's own
 * `VisibilityTimeout` (30s, outside the function's own 29s `Timeout`,
 * so a killed run's message is never redelivered beside it) and the
 * redelivery it schedules do the rest, from the backlog, from
 * scratch. The fifth receive is different: before reporting the
 * failure, this run appends the `checks-deferred` line and a
 * service-error line itself (both best-effort), so the debt a
 * dead-lettered message carries returns to the ledger the *next* run
 * drains rather than dying in the dead-letter queue with it — "no
 * check is lost for good" survives the DLQ.
 *
 * A re-run cannot fire twice or append a duplicate journal line, and
 * cannot wake a non-repeating watch twice (`liveWatches`,
 * `src/watch/ledger.ts`, drops one already in `watch-fired`, committed
 * before the mailbox post). A **repeating** watch can wake again on a
 * redelivery: today's resume path has the same exposure, so this node
 * does not add it — recorded here rather than left to be found.
 */

import { logGithubCalls, runWithRequestScope } from "../model/requestScope.js";
import { checksDeferredLine, type CheckKind } from "../model/deferredChecks.js";
import {
  logServiceError,
  logWriteStep,
  recordServiceError,
} from "../model/writeLog.js";
import type { StateStore } from "../model/store.js";
import type { PostCommitChecksDeps } from "../model/postCommitChecks.js";
import { createPostCommitChecks } from "../model/postCommitChecks.js";

/** Left free, after the checks' own budget, to build and return the
 * SQS response, *and* for the one commit a run may still make at the
 * end of this invocation — the backlog's own batched resumed-line
 * commit (node P2-N289, criterion 17), or the fifth receive's
 * `checks-deferred`/service-error pair: no longer the unbudgeted gap
 * the node's own note measured a run killed inside (fact 1 of the
 * specification, §1) — raised from 2,000 ms to cover one commit at its
 * measured worst plus a second for the response. The figure is the
 * node's own note's observed window, 2026-12-08, 16:04-16:05 UTC,
 * before this node's cuts to the commit and the content read (12,000
 * ms worst case, rounded up, plus 1,000 ms): this run's own batching
 * and call cuts should lower that worst case well below it, but no
 * post-cut measurement exists yet to tighten the figure against (this
 * node's own asks at close).
 *
 * Still kept at 13,000 ms by P2-N307 (criterion c7), for the same
 * reason: that node's criterion c6, the measured hour under load that
 * would give this figure's own commit durations to re-derive from,
 * reads against a deployment carrying P2-N307's own change, which
 * exists only once that node's pull request merges; no such window
 * exists yet at this close either. Left for whichever later
 * measurement first has one. */
export const CHECKS_RUN_MARGIN_MS = 13000;

/** The queue's own redrive policy (template.yaml): the fifth receive
 * is this run's last chance before the message reaches the dead-letter
 * queue. */
export const CHECKS_MAX_RECEIVES = 5;

export interface ChecksRecord {
  readonly messageId: string;
  readonly body: string;
  /** SQS's own `ApproximateReceiveCount`, 1 on the first delivery. */
  readonly receiveCount: number;
}

export interface ChecksBatchResult {
  readonly batchItemFailures: Array<{ itemIdentifier: string }>;
}

export interface ChecksMessage {
  readonly owner: string;
  readonly repo: string;
  readonly sha: string;
  readonly parentSha: string;
  readonly session: string | null;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

/** `null` when the body does not parse, is not an object, or is
 * missing a field a checks message must carry — `sha` or `parentSha`
 * above all (specification §4): a retry cannot fix either, so the
 * caller logs and moves on rather than failing the message. */
export function parseChecksMessage(body: string): ChecksMessage | null {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const v = value as Record<string, unknown>;
  if (
    !isNonEmptyString(v.owner) ||
    !isNonEmptyString(v.repo) ||
    !isNonEmptyString(v.sha) ||
    !isNonEmptyString(v.parentSha)
  ) {
    return null;
  }
  return {
    owner: v.owner,
    repo: v.repo,
    sha: v.sha,
    parentSha: v.parentSha,
    session: isNonEmptyString(v.session) ? v.session : null,
  };
}

/** Whether an `aws:sqs` record's body is a checks message
 * (`src/lambda.ts`'s own routing, criterion 3): parses and carries
 * `kind: "checks"` — never more than that, so a message this node's
 * own sender never shaped still routes to the mirror, where today's
 * parsing already reports it as a mirror failure rather than reaching
 * here to be silently accepted. */
export function isChecksMessageBody(body: string): boolean {
  try {
    const value = JSON.parse(body) as Record<string, unknown> | null;
    return (
      typeof value === "object" && value !== null && value.kind === "checks"
    );
  } catch {
    return false;
  }
}

export interface ChecksRunDeps {
  /** One message's project dependencies (`src/checks/default.ts`'s
   * own `defaultPostCommitChecksDeps`, or a test's fake), minus
   * `marginMs`, which this run always sets to `CHECKS_RUN_MARGIN_MS`. */
  depsFor: (
    project: { owner: string; repo: string },
    getRemainingTimeMs: () => number,
  ) => Omit<PostCommitChecksDeps, "marginMs">;
  now: () => Date;
  /** This invocation's own remaining time (production: the Lambda
   * context's `getRemainingTimeInMillis`). `Infinity` outside Lambda —
   * every test, and any local run — the same reading the request path
   * already gives an absent `getRemainingTimeMs`. */
  getRemainingTimeMs: () => number;
  /** The Lambda context's own `awsRequestId`, for the request scope's
   * `requestId` (specification §4): a record's own `messageId` with no
   * context, the `write-step`/`service-error` envelope's existing
   * fallback for a caller outside a request. */
  requestId?: string;
}

function timestamp(now: () => Date): string {
  return now()
    .toISOString()
    .replace(/\.\d{3}Z$/, "Z");
}

async function processOne(
  record: ChecksRecord,
  deps: ChecksRunDeps,
): Promise<boolean> {
  const message = parseChecksMessage(record.body);
  if (message === null) {
    logServiceError(
      "checks-message",
      new Error(
        "checks message missing owner, repo, sha or parentSha; not retried",
      ),
    );
    return true;
  }
  const project = { owner: message.owner, repo: message.repo };
  const checksDeps = deps.depsFor(project, deps.getRemainingTimeMs);
  const checks = createPostCommitChecks({
    ...checksDeps,
    marginMs: CHECKS_RUN_MARGIN_MS,
  });
  const entry = {
    sha: message.sha,
    parentSha: message.parentSha,
    session: message.session,
  };

  const startedAt = Date.now();
  // On the fifth receive, skip the backlog drain altogether (node
  // P2-N289, criterion 8): the whole invocation goes to this
  // message's own sha and, if time allows, `reportExhausted` below —
  // the one thing only a message this close to the dead-letter queue
  // can still do for itself.
  const backlogFinished =
    record.receiveCount >= CHECKS_MAX_RECEIVES
      ? true
      : await checks.resumePending();
  if (!backlogFinished) {
    // Less than this run's own margin was left once the backlog ran
    // (criterion 17): stop here, before even trying this message's
    // own sha, and report the batch item failure so SQS redelivers
    // with the backlog's resumed lines not yet committed.
    logWriteStep("checks-run", Date.now() - startedAt, {
      sha: entry.sha,
      deferred: true,
    });
    return false;
  }
  const deferred = await checks.runFor(entry);
  logWriteStep("checks-run", Date.now() - startedAt, { sha: entry.sha });
  if (deferred.length === 0) return true;

  if (record.receiveCount >= CHECKS_MAX_RECEIVES) {
    await reportExhausted(checksDeps.store(), deps.now, entry, deferred);
  }
  return false;
}

/** The fifth receive's own two lines (specification §4), both
 * best-effort: the debt returns to the ledger the next run drains
 * rather than dying in the dead-letter queue with this message. */
async function reportExhausted(
  store: StateStore,
  now: () => Date,
  entry: { sha: string; parentSha: string; session: string | null },
  checks: readonly CheckKind[],
): Promise<void> {
  const appendJournalLine = (message: string, buildLine: () => string) =>
    store.appendJournalLine(message, buildLine);
  try {
    await appendJournalLine(`checks deferred: ${checks.join(", ")}`, () =>
      checksDeferredLine({
        ts: timestamp(now),
        sha: entry.sha,
        parentSha: entry.parentSha,
        session: entry.session,
        checks,
      }),
    );
  } catch (err) {
    await recordServiceError(appendJournalLine, "checks-deferred-append", err, {
      sha: entry.sha,
    });
  }
  await recordServiceError(
    appendJournalLine,
    "checks-run-exhausted",
    new Error(
      `checks run for ${entry.sha} did not finish within ${CHECKS_MAX_RECEIVES} receives (${checks.join(", ")} outstanding)`,
    ),
    { sha: entry.sha },
  );
}

/** Processes every record independently: `batchItemFailures` names
 * only the ones that did not finish, so the event source mapping
 * (`ReportBatchItemFailures`) leaves only those for redelivery. */
export async function processChecksBatch(
  records: readonly ChecksRecord[],
  deps: ChecksRunDeps,
): Promise<ChecksBatchResult> {
  const batchItemFailures: Array<{ itemIdentifier: string }> = [];
  for (const record of records) {
    const message = parseChecksMessage(record.body);
    const ok = await runWithRequestScope(
      {
        requestId: deps.requestId ?? record.messageId,
        project: message ? `${message.owner}/${message.repo}` : null,
        place: "checks-run",
      },
      async () => {
        const result = await processOne(record, deps);
        // One `github-calls` line per checks run (node P2-N289,
        // criterion 1).
        logGithubCalls();
        return result;
      },
    );
    if (!ok) batchItemFailures.push({ itemIdentifier: record.messageId });
  }
  return { batchItemFailures };
}
