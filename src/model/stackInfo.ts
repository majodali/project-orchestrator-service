/**
 * The `stack` subject of `service_ops_read` (node P2-N268; the
 * specification of P2-N262, §7 and §10): the service's own stack
 * status, its last failed events, and its function's configuration
 * and alias versions — nothing account-wide, no data-plane read, no
 * write anywhere (D657).
 *
 * `StackInfoClient` is the seam, the same pattern `LogEventsClient`
 * gives `./killedRequests.ts`: kept here with no AWS SDK import, and
 * the one implementation that calls CloudFormation and Lambda
 * (`./cloudFormationLambdaClient.ts`) is built only in
 * `src/httpApp.ts`.
 */

import { isAbort, isAccessDenied } from "./awsErrorKind.js";
import { CHECK_TIME_MARGIN_MS, remainingBudgetMs } from "./checkBudget.js";
import { maskSecrets } from "./platformLog.js";

export interface RawStackEvent {
  readonly timestamp?: Date;
  readonly logicalResourceId?: string;
  readonly resourceStatus?: string;
  readonly resourceStatusReason?: string;
}

export interface RawStackDescription {
  readonly stackStatus?: string;
  readonly stackStatusReason?: string;
  readonly lastUpdatedTime?: Date;
}

export interface RawFunctionConfiguration {
  readonly runtime?: string;
  readonly memorySize?: number;
  readonly timeout?: number;
  readonly codeSha256?: string;
  readonly lastUpdateStatus?: string;
}

export interface RawAlias {
  readonly functionVersion?: string;
}

export interface StackInfoClient {
  describeStack(
    stackName: string,
    abortSignal: AbortSignal,
  ): Promise<RawStackDescription>;
  describeStackEvents(
    stackName: string,
    abortSignal: AbortSignal,
  ): Promise<readonly RawStackEvent[]>;
  getFunctionConfiguration(
    functionName: string,
    abortSignal: AbortSignal,
  ): Promise<RawFunctionConfiguration>;
  getAlias(
    functionName: string,
    aliasName: string,
    abortSignal: AbortSignal,
  ): Promise<RawAlias>;
}

/** Specification §8's "events in one answer" cap, read here as the
 * most failed events worth keeping — far fewer than 200, since the
 * plan's design fixes it at ten. */
const FAILED_EVENTS_CAP = 10;

/** Specification §8's "milliseconds on AWS calls" cap, the same
 * `readKilledRequests` (`./killedRequests.ts`) applies to its own one
 * call: 3,000, or the request's own remaining budget less the margin
 * every post-commit check already leaves, whichever is smaller — held
 * for the whole `stack` subject's four calls together, run in
 * parallel, not per call. */
const AWS_CALL_CAP_MS = 3000;

export type StackReadFailure = {
  readonly ok: false;
  readonly reason: "no-permission" | "refused" | "out-of-budget";
};

export interface StackFacts {
  readonly status: string | null;
  readonly statusReason: string | null;
  readonly lastUpdatedTime: string | null;
}

export interface StackEventFact {
  readonly time: string | null;
  readonly logicalId: string | null;
  readonly status: string | null;
  readonly reason: string | null;
}

export interface FunctionFacts {
  readonly runtime: string | null;
  readonly memorySize: number | null;
  readonly timeout: number | null;
  readonly codeSha: string | null;
  readonly lastUpdateStatus: string | null;
}

export interface AliasFacts {
  readonly live: string | null;
  readonly preprod: string | null;
}

export type StackReadResult =
  | {
      readonly ok: true;
      readonly stack: StackFacts | StackReadFailure;
      readonly failedEvents: readonly StackEventFact[] | StackReadFailure;
      readonly function: FunctionFacts | StackReadFailure;
      readonly aliases: AliasFacts | StackReadFailure;
    }
  | StackReadFailure;

function classify(err: unknown): StackReadFailure {
  if (isAbort(err)) return { ok: false, reason: "out-of-budget" };
  if (isAccessDenied(err)) return { ok: false, reason: "no-permission" };
  return { ok: false, reason: "refused" };
}

function isoOrNull(d: Date | undefined): string | null {
  return d ? d.toISOString() : null;
}

async function readStackFacts(
  client: StackInfoClient,
  stackName: string,
  abortSignal: AbortSignal,
): Promise<StackFacts | StackReadFailure> {
  try {
    const d = await client.describeStack(stackName, abortSignal);
    return {
      status: d.stackStatus ?? null,
      statusReason: d.stackStatusReason
        ? maskSecrets(d.stackStatusReason)
        : null,
      lastUpdatedTime: isoOrNull(d.lastUpdatedTime),
    };
  } catch (err) {
    return classify(err);
  }
}

async function readFailedEvents(
  client: StackInfoClient,
  stackName: string,
  abortSignal: AbortSignal,
): Promise<readonly StackEventFact[] | StackReadFailure> {
  try {
    const events = await client.describeStackEvents(stackName, abortSignal);
    return events
      .filter((e) => e.resourceStatus?.endsWith("_FAILED"))
      .slice(0, FAILED_EVENTS_CAP)
      .map((e) => ({
        time: isoOrNull(e.timestamp),
        logicalId: e.logicalResourceId ?? null,
        status: e.resourceStatus ?? null,
        reason: e.resourceStatusReason
          ? maskSecrets(e.resourceStatusReason)
          : null,
      }));
  } catch (err) {
    return classify(err);
  }
}

async function readFunctionFacts(
  client: StackInfoClient,
  functionName: string,
  abortSignal: AbortSignal,
): Promise<FunctionFacts | StackReadFailure> {
  try {
    const f = await client.getFunctionConfiguration(functionName, abortSignal);
    return {
      runtime: f.runtime ?? null,
      memorySize: f.memorySize ?? null,
      timeout: f.timeout ?? null,
      codeSha: f.codeSha256 ?? null,
      lastUpdateStatus: f.lastUpdateStatus ?? null,
    };
  } catch (err) {
    return classify(err);
  }
}

async function readAliasFacts(
  client: StackInfoClient,
  functionName: string,
  abortSignal: AbortSignal,
): Promise<AliasFacts | StackReadFailure> {
  try {
    const [live, preprod] = await Promise.all([
      client.getAlias(functionName, "live", abortSignal),
      client.getAlias(functionName, "preprod", abortSignal),
    ]);
    return {
      live: live.functionVersion ?? null,
      preprod: preprod.functionVersion ?? null,
    };
  } catch (err) {
    return classify(err);
  }
}

/** Reads the `stack` subject (specification §10), the four calls run
 * together under one shared budget: `stackName` and `functionName`
 * are `undefined` outside Lambda (no `STACK_NAME` or
 * `AWS_LAMBDA_FUNCTION_NAME`, every test and `npm run dev`), answered
 * as `refused` whole, the same as `./killedRequests.ts` answers an
 * unconfigured log group. */
export async function readStackInfo(
  client: StackInfoClient,
  stackName: string | undefined,
  functionName: string | undefined,
  getRemainingTimeMs: () => number,
): Promise<StackReadResult> {
  if (!stackName || !functionName) return { ok: false, reason: "refused" };
  const budgetMs = Math.min(
    AWS_CALL_CAP_MS,
    remainingBudgetMs(getRemainingTimeMs, CHECK_TIME_MARGIN_MS),
  );
  if (budgetMs <= 0) return { ok: false, reason: "out-of-budget" };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), budgetMs);
  try {
    const [stack, failedEvents, functionFacts, aliases] = await Promise.all([
      readStackFacts(client, stackName, controller.signal),
      readFailedEvents(client, stackName, controller.signal),
      readFunctionFacts(client, functionName, controller.signal),
      readAliasFacts(client, functionName, controller.signal),
    ]);
    return { ok: true, stack, failedEvents, function: functionFacts, aliases };
  } finally {
    clearTimeout(timer);
  }
}
