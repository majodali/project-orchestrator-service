/**
 * Production wiring for the held state's writer (node P2-N025, C4;
 * P2-N190), the same pattern `src/marker/default.ts` gives the
 * version marker: an unconfigured deployment — `HELD_STATE` unset or
 * `off`, or a deployment that has not yet applied this node's stack
 * update — answers `undefined`, so `StateStore.write` runs exactly as
 * it did before this node (src/model/store.ts treats `undefined` as
 * "nothing to do here", the same way it already does for `marker`).
 *
 * The bucket is `STATE_BUCKET_NAME`, shared with C3's marker (D243);
 * the table and queue are this node's own.
 */

import { DynamoVersionTable } from "./dynamoVersionTable.js";
import { HeldStateStore } from "./heldStateStore.js";
import type { HeldStateWriter } from "./heldStateStore.js";
import { SqsMirrorQueue } from "./mirrorQueue.js";
import { readHeldStateMode } from "./settings.js";
import { S3VersionObjectStore } from "./versionObjects.js";

function regionFrom(env: NodeJS.ProcessEnv): string {
  return env.AWS_REGION ?? "us-east-1";
}

let cached: HeldStateWriter | undefined;
let cachedKey: string | undefined;

/** `undefined` under `HELD_STATE=off` (or unset), and also when the
 * mode calls for it but the resources are not configured yet — a
 * stack update not yet applied is not a crash, the same reasoning
 * `getDefaultVersionMarker` gives an unset `STATE_BUCKET_NAME`. */
export function getDefaultHeldStateWriter(
  env: NodeJS.ProcessEnv = process.env,
): HeldStateWriter | undefined {
  if (readHeldStateMode(env) === "off") return undefined;
  const table = env.HELD_STATE_TABLE_NAME;
  const bucket = env.STATE_BUCKET_NAME;
  const queueUrl = env.HELD_STATE_QUEUE_URL;
  if (!table || !bucket || !queueUrl) return undefined;

  const key = `${table}|${bucket}|${queueUrl}|${regionFrom(env)}`;
  if (cached && cachedKey === key) return cached;
  const region = regionFrom(env);
  cached = new HeldStateStore(
    new DynamoVersionTable(table, region),
    new S3VersionObjectStore(bucket, region),
    new SqsMirrorQueue(queueUrl, region),
  );
  cachedKey = key;
  return cached;
}

export function resetDefaultHeldStateWriterForTests(): void {
  cached = undefined;
  cachedKey = undefined;
}
