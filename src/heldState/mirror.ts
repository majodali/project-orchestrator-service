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
 *
 * Before any of that, this consumer compares the branch head with
 * `lastMirroredSha` (node P2-N192, criteria 15 and 16): a head it did
 * not itself write is a divergence — D244 makes the held state
 * authoritative, so a hand change on the record is reported, never
 * overwritten and never adopted. The same report covers a version
 * this consumer still cannot mirror once its retries above are spent:
 * both land in the version marker's `unexpected` field
 * (src/marker/s3Marker.ts), the place C5's webhook alert was already
 * going to use for "something happened to the record that the
 * service did not do".
 */

import { GithubFetchError } from "../planRegister/registerFetcher.js";
import { logServiceError } from "../model/writeLog.js";
import type { CommitReader } from "../planRegister/registerFetcher.js";
import type { GitWriter } from "../planRegister/gitWriter.js";
import type { CommitComparer } from "../planRegister/commitCompare.js";
import type { MirrorDivergence, VersionMarker } from "../marker/s3Marker.js";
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

/** The branch head the mirror is about to build on is not the commit
 * it last wrote itself (criterion 15). Thrown instead of committing,
 * so `processMirrorBatch` backs this message off like any other
 * failure — the divergence is already reported by the time this is
 * thrown, never only logged. */
export class DivergenceDetectedError extends Error {
  readonly project: string;
  readonly version: number;

  constructor(project: string, version: number, head: string) {
    super(
      `${project} version ${version}: branch head ${head} is not the commit the mirror last wrote`,
    );
    this.name = "DivergenceDetectedError";
    this.project = project;
    this.version = version;
  }
}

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
 * (src/projects.ts's per-repository caches, in production), plus the
 * compare-commits client the divergence report names changed paths
 * with. */
export interface MirrorGitAccess {
  readerFor(owner: string, repo: string): CommitReader;
  writerFor(owner: string, repo: string): GitWriter;
  comparerFor(owner: string, repo: string): CommitComparer;
}

export interface MirrorDeps {
  table: VersionTable;
  objects: VersionObjectReader;
  git: MirrorGitAccess;
  visibility: MirrorVisibility;
  /** Where a divergence is reported (criteria 15 and 16): read first
   * to carry its other fields over unchanged, then written, the same
   * pattern the webhook route (C5) uses. `undefined` on a deployment
   * with no bucket configured yet, the same reading `StateStore.write`'s
   * own marker gives (src/model/store.ts) — the commit is still
   * refused, only the report is skipped. */
  marker?: VersionMarker;
  now?: () => Date;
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
      // Logged only (node P2-N266, criterion 1): this consumer is the
      // SQS event source, not a request behind `/mcp` or `/view`, so
      // there is no request scope to read a project from and no
      // `StateStore` at hand to journal through — only `deps.git`'s
      // raw reader/writer, which `appendJournalLine` is not built on.
      // The project is named when the body at least parses; the
      // message's own backoff and, past the stated retries,
      // `reportMirrorFailed`'s marker report below are this
      // consumer's own record of a persistent failure.
      let project: string | null = null;
      try {
        const body = JSON.parse(record.body) as Partial<MirrorMessageBody>;
        project = body.owner && body.repo ? `${body.owner}/${body.repo}` : null;
      } catch {
        // The body itself does not parse; `mirrorOne` already failed
        // for that same reason, with no project to name.
      }
      logServiceError("mirror-attempt", err, { project });
      // A divergent head already reported itself inside `mirrorOne`
      // (criterion 15); retrying never resolves it, so this attempt
      // is not a second cause to report. Any other failure, once the
      // stated retries are spent, is a divergence of its own
      // (criterion 15's note 3): the version, the error and when.
      if (
        !(err instanceof DivergenceDetectedError) &&
        record.receiveCount >= MIRROR_BACKOFF_SECONDS.length
      ) {
        await reportMirrorFailed(record, deps, err);
      }
      await deps.visibility.extend(
        record.receiptHandle,
        backoffSecondsFor(record.receiveCount),
      );
      batchItemFailures.push({ itemIdentifier: record.messageId });
    }
  }
  return { batchItemFailures };
}

/** Best-effort, like `StateStore`'s own marker write (src/model/store.ts):
 * a reporting failure never stops the batch item from backing off and
 * being retried, it only leaves the report stale until the next one. */
async function reportMirrorFailed(
  record: MirrorRecord,
  deps: MirrorDeps,
  err: unknown,
): Promise<void> {
  if (!deps.marker) return;
  let message: MirrorMessageBody;
  try {
    message = JSON.parse(record.body) as MirrorMessageBody;
  } catch {
    return;
  }
  await writeDivergence(deps.marker, message, null, {
    kind: "mirror-failed",
    version: message.version,
    error: err instanceof Error ? err.message : String(err),
    at: (deps.now ?? (() => new Date()))().toISOString(),
  });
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

  if (item?.lastMirroredSha && resolved.sha !== item.lastMirroredSha) {
    await reportHeadDivergence(
      deps,
      message,
      item.lastMirroredSha,
      resolved.sha,
    );
    throw new DivergenceDetectedError(project, message.version, resolved.sha);
  }

  const journal = await readOptional(reader, resolved.sha, payload.journalPath);

  const files = new Map<string, string>([
    [STATE_PATH, payload.state],
    [REGISTER_PATH, renderRegister(state)],
    [PLAN_PATH, renderPlan(state)],
    [BACKLOG_PATH, renderBacklog(state)],
    [payload.journalPath, appendLine(journal, payload.journalLine)],
  ]);
  if (payload.reportFile) {
    files.set(payload.reportFile.path, payload.reportFile.content);
  }

  const result = await writer.commitFiles({
    branch: resolved.ref,
    expectedHeadSha: resolved.sha,
    message: payload.message,
    files,
  });

  await deps.table.markMirrored(project, message.version, result.sha);
}

/** Names the commit and the paths that moved since `lastMirroredSha`
 * (criterion 15) and writes the report — best-effort, the same
 * reading `reportMirrorFailed` gives a reporting failure: the
 * divergence is still thrown and the commit still refused either
 * way, so a stale report is never mistaken for silence about it. */
async function reportHeadDivergence(
  deps: MirrorDeps,
  message: MirrorMessageBody,
  lastMirroredSha: string,
  head: string,
): Promise<void> {
  if (!deps.marker) return;
  try {
    const comparer = deps.git.comparerFor(message.owner, message.repo);
    const paths = await comparer.changedPaths(
      message.owner,
      message.repo,
      lastMirroredSha,
      head,
    );
    await writeDivergence(deps.marker, message, head, {
      kind: "unmirrored-head",
      version: message.version,
      commit: head,
      paths,
      at: (deps.now ?? (() => new Date()))().toISOString(),
    });
  } catch (err) {
    logServiceError("mirror-divergence-report", err, {
      project: `${message.owner}/${message.repo}`,
    });
  }
}

/** Reads the marker first, the same seam the webhook route (C5) reads
 * (`VersionMarkerReader.read`), and writes the divergence back with
 * every other field carried over unchanged: `sha` moves to `head`
 * when there is one to report (an unmirrored head is new information
 * about the branch, the same reading C5 gives its own push), and
 * `serviceSha` never changes here — this write is never the
 * service's own. Best-effort: never stops the caller from still
 * throwing or backing the message off. */
async function writeDivergence(
  marker: VersionMarker,
  message: MirrorMessageBody,
  head: string | null,
  divergence: MirrorDivergence,
): Promise<void> {
  try {
    const existing = await marker.read(message.owner, message.repo);
    await marker.write(message.owner, message.repo, {
      sha: head ?? existing?.sha ?? "",
      // An unmirrored head is new information about the branch
      // (`head` given): the same reading C5 gives its own push. No
      // head to report (a retries-exhausted failure) changes nothing
      // about the branch, so `writtenAt` stays as it was.
      writtenAt:
        head !== null ? divergence.at : (existing?.writtenAt ?? divergence.at),
      serviceSha: existing?.serviceSha ?? null,
      unexpected: divergence,
    });
  } catch (err) {
    logServiceError("mirror-divergence-report", err, {
      project: `${message.owner}/${message.repo}`,
    });
  }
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
