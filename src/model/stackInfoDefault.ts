/**
 * Production wiring for the `stack` subject's read (node P2-N268):
 * one client for the whole deployment, the service's own stack and
 * function named from the Lambda environment — `STACK_NAME` (a new
 * variable, `!Ref AWS::StackName`, `template.yaml`) and
 * `AWS_LAMBDA_FUNCTION_NAME` (Lambda's own reserved variable, the
 * same one `./killedRequestsDefault.ts` reads for the log group's
 * name).
 *
 * Kept out of `src/view/` itself (test/viewSource.test.ts, V6/V17):
 * only `src/httpApp.ts` calls this, the same split
 * `./killedRequestsDefault.ts` and `src/heldState/default.ts` use.
 */

import { CloudFormationLambdaClient } from "./cloudFormationLambdaClient.js";
import type { StackInfoClient } from "./stackInfo.js";

let cached: CloudFormationLambdaClient | undefined;
let cachedRegion: string | undefined;

function regionFrom(env: NodeJS.ProcessEnv): string {
  return env.AWS_REGION ?? "us-east-1";
}

/** `undefined` outside Lambda — every test, and `npm run dev` — the
 * same reasoning `getDefaultLogEventsClient` gives
 * (`./killedRequestsDefault.ts`): no client is built at all rather
 * than one built and left unused. One shared instance per region
 * otherwise, re-read from `env` on every call rather than once at
 * module load, since a test changes `process.env` between calls. */
export function getDefaultStackInfoClient(
  env: NodeJS.ProcessEnv = process.env,
): StackInfoClient | undefined {
  if (!env.STACK_NAME || !env.AWS_LAMBDA_FUNCTION_NAME) return undefined;
  const region = regionFrom(env);
  if (cached && cachedRegion === region) return cached;
  cached = new CloudFormationLambdaClient(region);
  cachedRegion = region;
  return cached;
}

/** The service's own stack name, `undefined` outside Lambda or a
 * deployment that predates this node (`./stackInfo.ts` already
 * answers `refused` for an `undefined` name, the same as any other
 * reason the read cannot be made). */
export function defaultStackName(
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  return env.STACK_NAME;
}

/** The function's own name, `undefined` outside Lambda. */
export function defaultFunctionName(
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  return env.AWS_LAMBDA_FUNCTION_NAME;
}

/** Test-only escape hatch, the same pattern as
 * `resetDefaultLogEventsClientForTests`. */
export function resetDefaultStackInfoClientForTests(): void {
  cached = undefined;
  cachedRegion = undefined;
}
