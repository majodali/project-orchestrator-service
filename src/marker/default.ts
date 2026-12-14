/**
 * Production wiring for the version marker (node P2-N025, C3), kept
 * separate from the GitHub App wiring in
 * src/planRegister/defaultFetcher.ts: this reads AWS credentials from
 * the Lambda execution role, never from Secrets Manager, and one
 * bucket serves every project, unlike the per-repository GitHub App
 * clients that file builds.
 *
 * Unlike `getDefaultGitWriter` and its neighbours, an unconfigured
 * deployment is not an error here: `STATE_BUCKET_NAME` unset answers
 * `undefined`, so a deployment from before this node — or one that
 * has not yet applied the stack update that creates the bucket —
 * keeps writing and serving the view exactly as it did before this
 * node, with no marker written and no presigned URL offered to the
 * page (src/view/routes.ts, src/model/store.ts both treat `undefined`
 * as "nothing to do here").
 */

import { S3VersionMarker, s3Origin } from "./s3Marker.js";
import type { VersionMarker } from "./s3Marker.js";
import { S3HeartbeatRecordStore } from "./s3Heartbeat.js";
import type { HeartbeatRecordStore } from "./s3Heartbeat.js";

export { s3Origin } from "./s3Marker.js";
export type { VersionMarker, VersionMarkerData } from "./s3Marker.js";
export type { HeartbeatRecordStore } from "./s3Heartbeat.js";

let cached: S3VersionMarker | undefined;
let cachedBucket: string | undefined;

let cachedHeartbeat: S3HeartbeatRecordStore | undefined;
let cachedHeartbeatBucket: string | undefined;

/** The region a presigned URL is signed for, and the one
 * `s3Origin` below computes the browser's `connect-src` entry
 * against: `AWS_REGION`, which Lambda sets in every invocation
 * environment, with `us-east-1` the fallback `aws-sdk` itself would
 * otherwise resolve to locally (`npm run dev`, a test). */
function regionFrom(env: NodeJS.ProcessEnv): string {
  return env.AWS_REGION ?? "us-east-1";
}

/** One shared instance per configured bucket: the bucket is the whole
 * deployment's, not per-repository, so this caches on the bucket name
 * alone, re-read from `env` on an unconfigured deployment's own next
 * call rather than once at module load (a test changes `env` between
 * calls; so does `STATE_BUCKET_NAME` arriving only after a later
 * deploy, not a process restart, in a long-lived local server). */
export function getDefaultVersionMarker(
  env: NodeJS.ProcessEnv = process.env,
): VersionMarker | undefined {
  const bucket = env.STATE_BUCKET_NAME;
  if (!bucket) return undefined;
  if (cached && cachedBucket === bucket) return cached;
  cached = new S3VersionMarker(bucket, regionFrom(env));
  cachedBucket = bucket;
  return cached;
}

/** The origin a presigned URL from the configured bucket is served
 * from, for the view's Content-Security-Policy (src/view/routes.ts);
 * `undefined` on an unconfigured deployment, same as the marker
 * itself above. */
export function defaultMarkerOrigin(
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const bucket = env.STATE_BUCKET_NAME;
  if (!bucket) return undefined;
  return s3Origin(bucket, regionFrom(env));
}

/** Test-only escape hatch, the same pattern as
 * `resetDefaultRegisterFetcherForTests` (defaultFetcher.ts): clears
 * the cached instance so a test can re-exercise configuration loading
 * after changing `process.env.STATE_BUCKET_NAME`. */
export function resetDefaultVersionMarkerForTests(): void {
  cached = undefined;
  cachedBucket = undefined;
}

/** The heartbeat's own tick record (node P2-N293, specification §5):
 * the same bucket as the version marker above, same caching, same
 * "unconfigured is not an error" reading — `undefined` with
 * `STATE_BUCKET_NAME` unset, which every test and every local run
 * leaves unset. */
export function getDefaultHeartbeatRecordStore(
  env: NodeJS.ProcessEnv = process.env,
): HeartbeatRecordStore | undefined {
  const bucket = env.STATE_BUCKET_NAME;
  if (!bucket) return undefined;
  if (cachedHeartbeat && cachedHeartbeatBucket === bucket)
    return cachedHeartbeat;
  cachedHeartbeat = new S3HeartbeatRecordStore(bucket, regionFrom(env));
  cachedHeartbeatBucket = bucket;
  return cachedHeartbeat;
}

export function resetDefaultHeartbeatRecordStoreForTests(): void {
  cachedHeartbeat = undefined;
  cachedHeartbeatBucket = undefined;
}
