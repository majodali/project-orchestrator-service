/**
 * Production wiring for the mirror consumer's dependencies
 * (src/heldState/mirror.ts), read by `src/lambda.ts` on an SQS event.
 * The same table, bucket and queue `src/heldState/default.ts` wires
 * for the writer side; the git access is the service's existing
 * per-repository GitHub App clients (src/projects.ts), one more use
 * of the same cache every write and read already shares. The version
 * marker (src/marker/default.ts) is where a divergence lands
 * (P2-N192); `undefined` on a deployment with no bucket configured
 * yet, the same reading `StateStore.write` gives its own marker.
 */

import {
  getDefaultCommitComparer,
  getDefaultCommitReader,
  getDefaultGitWriter,
} from "../planRegister/defaultFetcher.js";
import type { CommitReader } from "../planRegister/registerFetcher.js";
import type { GitWriter } from "../planRegister/gitWriter.js";
import type { CommitComparer } from "../planRegister/commitCompare.js";
import { getDefaultVersionMarker } from "../marker/default.js";

import { DynamoVersionTable } from "./dynamoVersionTable.js";
import { SqsMirrorQueue } from "./mirrorQueue.js";
import type { MirrorDeps } from "./mirror.js";
import { S3VersionObjectStore } from "./versionObjects.js";

function regionFrom(env: NodeJS.ProcessEnv): string {
  return env.AWS_REGION ?? "us-east-1";
}

const gitAccess = {
  readerFor(owner: string, repo: string): CommitReader {
    return getDefaultCommitReader(owner, repo);
  },
  writerFor(owner: string, repo: string): GitWriter {
    return getDefaultGitWriter(owner, repo);
  },
  comparerFor(owner: string, repo: string): CommitComparer {
    return getDefaultCommitComparer(owner, repo);
  },
};

let cached: MirrorDeps | undefined;
let cachedKey: string | undefined;

/** `undefined` when the table or the queue is not configured yet —
 * an SQS event should never arrive in that case (nothing would have
 * enqueued it), but a deployment reading an old message after a
 * rollback is not a crash. */
export function getDefaultMirrorDeps(
  env: NodeJS.ProcessEnv = process.env,
): MirrorDeps | undefined {
  const table = env.HELD_STATE_TABLE_NAME;
  const bucket = env.STATE_BUCKET_NAME;
  const queueUrl = env.HELD_STATE_QUEUE_URL;
  if (!table || !bucket || !queueUrl) return undefined;

  const key = `${table}|${bucket}|${queueUrl}|${regionFrom(env)}`;
  if (cached && cachedKey === key) return cached;
  const region = regionFrom(env);
  const queue = new SqsMirrorQueue(queueUrl, region);
  cached = {
    table: new DynamoVersionTable(table, region),
    objects: new S3VersionObjectStore(bucket, region),
    git: gitAccess,
    visibility: queue,
    marker: getDefaultVersionMarker(env),
  };
  cachedKey = key;
  return cached;
}

export function resetDefaultMirrorDepsForTests(): void {
  cached = undefined;
  cachedKey = undefined;
}
