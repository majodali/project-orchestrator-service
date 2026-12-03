/**
 * The mirror consumer (node P2-N025, C4, "The mirror"; this node,
 * P2-N190, carries criterion 12): the queue's own event source on
 * `McpFunction` (the same function the MCP endpoint runs, a second
 * event source — template.yaml), reading one FIFO message per
 * accepted version.
 *
 * Under `HELD_STATE=mirror`, `StateStore.write` already marks the
 * mirror caught up in the same act as its own git commit (the
 * version table's `take`, src/heldState/heldStateStore.ts), so a
 * message for the project this deployment actually writes finds
 * nothing left to do: `mirroredVersion` is already at or past the
 * message's version, and this consumer commits nothing a second time.
 * A message whose record is genuinely behind — proven here by a test
 * that starts the fake table there on purpose — makes this consumer
 * reproduce `StateStore.write`'s own commit from the version's stored
 * payload, then advance `mirroredVersion` itself.
 *
 * Retries are the queue's, made explicit here rather than left to the
 * queue's own default visibility timeout: on a failure, this consumer
 * sets the next visibility itself, 30, 60, 120, 300 and 600 seconds by
 * the receive count SQS reports, matching the redrive policy's five
 * receives before the dead-letter queue (template.yaml).
 */

import { GithubFetchError } from "../planRegister/registerFetcher.js";
import type { CommitReader } from "../planRegister/registerFetcher.js";
import type { GitWriter } from "../planRegister/gitWriter.js";
import {
  BACKLOG_PATH,
  PLAN_PATH,
  REGISTER_PATH,
  STATE_PATH,
  appendLine,
  parseState,
} from "../model/store.js";
import { renderBacklog, renderPlan, renderRegister } from "../model/render.js";
import type { VersionObjectReader, VersionTable } from "./heldStateStore.js";

/** The explicit backoff this consumer sets on a failed attempt, by
 * receive count (1-indexed): the specification's own five figures. A
 * receive count past the array's end — should never happen once the
 * queue's `maxReceiveCount` is 5 — holds at the last, longest wait
 * rather than throwing. */
export const MIRROR_BACKOFF_SECONDS: readonly number[] = [
  30, 60, 120, 300, 600,
];

export function backoffSecondsFor(receiveCount: number): number {
  const index = Math.min(
    Math.max(receiveCount, 1),
    MIRROR_BACKOFF_SECONDS.length,
  );
  return MIRROR_BACKOFF_SECONDS[index - 1]!;
}

export interface MirrorMessageBody {
  owner: string;
  repo: string;
  version: number;
}

/** One queue delivery, however the caller's own event shape names
 * these fields (src/lambda.ts maps the Lambda SQS event into this). */
export interface MirrorRecord {
  messageId: string;
  receiptHandle: string;
  body: string;
  /** SQS's own `ApproximateReceiveCount`, 1 on the first delivery. */
  receiveCount: number;
}

export interface MirrorVisibility {
  extend(receiptHandle: string, seconds: number): Promise<void>;
}

/** The per-project git clients a mirror commit needs: the same
 * `CommitReader`/`GitWriter` pair every other write goes through
 * (src/projects.ts's per-repository caches, in production). */
export interface MirrorGitAccess {
  readerFor(owner: string, repo: string): CommitReader;
  writerFor(owner: string, repo: string): GitWriter;
}

export interface MirrorDeps {
  table: VersionTable;
  objects: VersionObjectReader;
  git: MirrorGitAccess;
  visibility: MirrorVisibility;
}

export interface MirrorBatchResult {
  batchItemFailures: Array<{ itemIdentifier: string }>;
}

/** Processes every record independently: one failure sets that
 * message's own backoff and reports it as a batch item failure (so
 * the event source mapping, configured with `ReportBatchItemFailures`,
 * leaves only that message for redelivery), never failing the records
 * that succeeded beside it. */
export async function processMirrorBatch(
  records: readonly MirrorRecord[],
  deps: MirrorDeps,
): Promise<MirrorBatchResult> {
  const batchItemFailures: Array<{ itemIdentifier: string }> = [];
  for (const record of records) {
    try {
      await mirrorOne(record, deps);
    } catch (err) {
      console.error(
        "mirror attempt failed:",
        record.messageId,
        err instanceof Error ? err.message : String(err),
      );
      await deps.visibility.extend(
        record.receiptHandle,
        backoffSecondsFor(record.receiveCount),
      );
      batchItemFailures.push({ itemIdentifier: record.messageId });
    }
  }
  return { batchItemFailures };
}

async function mirrorOne(
  record: MirrorRecord,
  deps: MirrorDeps,
): Promise<void> {
  const message = JSON.parse(record.body) as MirrorMessageBody;
  const project = `${message.owner}/${message.repo}`;
  const item = await deps.table.read(project);
  if (item && item.mirroredVersion >= message.version) {
    // Already caught up — StateStore.write's own commit did this
    // (criterion: no second commit for the project this deployment
    // actually writes).
    return;
  }

  const payload = await deps.objects.getVersion(
    message.owner,
    message.repo,
    message.version,
  );
  const { state, findings } = parseState(payload.state);
  if (state === null) {
    throw new Error(
      `held version ${message.version} of ${project} does not validate: ` +
        findings.map((f) => f.message).join("; "),
    );
  }

  const reader = deps.git.readerFor(message.owner, message.repo);
  const writer = deps.git.writerFor(message.owner, message.repo);
  const resolved = await reader.resolveRef();
  const journal = await readOptional(reader, resolved.sha, payload.journalPath);

  const files = new Map<string, string>([
    [STATE_PATH, payload.state],
    [REGISTER_PATH, renderRegister(state)],
    [PLAN_PATH, renderPlan(state)],
    [BACKLOG_PATH, renderBacklog(state)],
    [payload.journalPath, appendLine(journal, payload.journalLine)],
  ]);

  const result = await writer.commitFiles({
    branch: resolved.ref,
    expectedHeadSha: resolved.sha,
    message: payload.message,
    files,
  });

  await deps.table.markMirrored(project, message.version, result.sha);
}

async function readOptional(
  reader: CommitReader,
  sha: string,
  path: string,
): Promise<string> {
  try {
    return await reader.readFileAtSha(sha, path);
  } catch (err) {
    if (err instanceof GithubFetchError && err.status === 404) return "";
    throw err;
  }
}
