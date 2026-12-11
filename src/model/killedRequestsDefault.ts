/**
 * Production wiring for the killed-request read (node P2-N267): one
 * client for the whole deployment, the function's own log group and
 * region read from the Lambda-provided environment
 * (`AWS_LAMBDA_LOG_GROUP_NAME`, `AWS_REGION`) — never configured in
 * `template.yaml`, unlike `STATE_BUCKET_NAME`
 * (src/marker/default.ts): both are reserved variables Lambda itself
 * sets in every invocation environment, so there is nothing for a
 * deployment to leave unset the way an unconfigured bucket is.
 *
 * Kept out of `src/view/` itself (test/viewSource.test.ts, V6/V17):
 * only `src/httpApp.ts` calls this, the same split
 * `src/heldState/default.ts` and `src/marker/default.ts` use.
 */

import { CloudWatchLogEventsClient } from "./cloudWatchLogEventsClient.js";
import type { LogEventsClient } from "./killedRequests.js";

let cached: CloudWatchLogEventsClient | undefined;
let cachedRegion: string | undefined;

function regionFrom(env: NodeJS.ProcessEnv): string {
  return env.AWS_REGION ?? "us-east-1";
}

/** `undefined` outside Lambda — every test, and `npm run dev` — the
 * same reasoning `getDefaultHeldStateWriter` gives an unconfigured
 * deployment (src/heldState/default.ts): no client is built at all
 * rather than one built and left unused, so no test here ever
 * constructs a real AWS SDK client. One shared instance per region
 * otherwise, rebuilt only when the region changes, re-read from `env`
 * on every call rather than once at module load, since a test changes
 * `process.env` between calls. */
export function getDefaultLogEventsClient(
  env: NodeJS.ProcessEnv = process.env,
): LogEventsClient | undefined {
  if (!env.AWS_LAMBDA_LOG_GROUP_NAME) return undefined;
  const region = regionFrom(env);
  if (cached && cachedRegion === region) return cached;
  cached = new CloudWatchLogEventsClient(region);
  cachedRegion = region;
  return cached;
}

/** The function's own log group, `undefined` outside Lambda
 * (`./killedRequests.ts` already answers `refused` for an `undefined`
 * log group, the same as any other reason the read cannot be made). */
export function defaultLogGroupName(
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  return env.AWS_LAMBDA_LOG_GROUP_NAME;
}

/** Test-only escape hatch, the same pattern as
 * `resetDefaultVersionMarkerForTests`. */
export function resetDefaultLogEventsClientForTests(): void {
  cached = undefined;
  cachedRegion = undefined;
}
