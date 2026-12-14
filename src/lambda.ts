/**
 * AWS Lambda entry point — chunk 1 child B. Wraps the same
 * `createApp()` Hono app the local dev server runs (src/localServer.ts)
 * with `hono/aws-lambda`'s `handle()`, which adapts API Gateway
 * (v1 and v2), ALB, and Lambda Function URL events to and from the Web
 * Standard Request/Response objects the app already speaks — no
 * separate HTTP-framing code path to drift from what is verified
 * locally.
 *
 * See template.yaml for the function definition (Node.js 22 runtime,
 * HTTP API trigger, esbuild bundling) and docs/runbook.md for how this
 * gets deployed.
 *
 * node P2-N025, C4 (P2-N190): the same function is also the mirror's
 * queue consumer, a second event source in template.yaml — one
 * function, one exported handler, so `handler` here dispatches by the
 * event's own shape: an SQS event (`Records` whose `eventSource` is
 * `aws:sqs`) goes to the mirror consumer or the checks runner,
 * depending on what each record's own body carries; anything else
 * goes to the same Hono app as before this node.
 *
 * node P2-N276: a `kind: "checks"` record (`src/checks/queue.ts`'s own
 * send) goes to the checks runner (`src/checks/consumer.ts`); every
 * other `aws:sqs` record goes to today's mirror path, called with
 * those records only, so a checks-only event needs no mirror
 * dependency configured and a mirror-only event needs no checks queue
 * configured either.
 *
 * node P2-N293: a `kind: "heartbeat"` record
 * (`src/fire/heartbeatQueue.ts`'s own send) goes to the heartbeat's
 * own tick (`src/fire/heartbeatConsumer.ts`), tested *ahead of*
 * `isChecksMessageBody`: today every non-`checks` record goes to the
 * mirror, which would report a heartbeat as a mirror failure, so this
 * is a third branch, not folded into either of the other two.
 */

import { handle } from "hono/aws-lambda";
import type { LambdaContext, LambdaEvent } from "hono/aws-lambda";

import { createApp } from "./httpApp.js";
import { getDefaultMirrorDeps } from "./heldState/defaultMirror.js";
import { processMirrorBatch } from "./heldState/mirror.js";
import type { MirrorBatchResult, MirrorRecord } from "./heldState/mirror.js";
import { logServiceError } from "./model/writeLog.js";
import { defaultPostCommitChecksDeps } from "./checks/default.js";
import {
  isChecksMessageBody,
  processChecksBatch,
  type ChecksBatchResult,
  type ChecksRecord,
} from "./checks/consumer.js";
import { getDefaultHeartbeatQueue } from "./fire/heartbeatDefault.js";
import { getDefaultHeartbeatRecordStore } from "./marker/default.js";
import {
  isHeartbeatMessageBody,
  processHeartbeatBatch,
  type HeartbeatBatchResult,
  type HeartbeatRecord,
} from "./fire/heartbeatConsumer.js";

const httpHandler = handle(createApp());

interface SqsEventRecord {
  messageId: string;
  receiptHandle: string;
  body: string;
  eventSource: string;
  attributes?: { ApproximateReceiveCount?: string };
}

interface SqsEvent {
  Records: SqsEventRecord[];
}

function isSqsEvent(event: LambdaEvent | SqsEvent): event is SqsEvent {
  const records = (event as Partial<SqsEvent>).Records;
  return (
    Array.isArray(records) &&
    records.length > 0 &&
    records.every((r) => r.eventSource === "aws:sqs")
  );
}

async function handleMirrorEvent(
  records: SqsEventRecord[],
): Promise<MirrorBatchResult> {
  const mirrorRecords: MirrorRecord[] = records.map((r) => ({
    messageId: r.messageId,
    receiptHandle: r.receiptHandle,
    body: r.body,
    receiveCount: Number(r.attributes?.ApproximateReceiveCount ?? "1"),
  }));
  const deps = getDefaultMirrorDeps();
  if (!deps) {
    // No project is nameable here: the deployment has no held state
    // configured at all, so there is no project-specific journal to
    // append to either (node P2-N266, criterion 1) — logged only.
    logServiceError(
      "mirror-event",
      new Error(
        "mirror event received but the held state's table, bucket or queue is not configured",
      ),
    );
    return {
      batchItemFailures: mirrorRecords.map((r) => ({
        itemIdentifier: r.messageId,
      })),
    };
  }
  return processMirrorBatch(mirrorRecords, deps);
}

function handleChecksEvent(
  records: SqsEventRecord[],
  context?: LambdaContext,
): Promise<ChecksBatchResult> {
  const checksRecords: ChecksRecord[] = records.map((r) => ({
    messageId: r.messageId,
    body: r.body,
    receiveCount: Number(r.attributes?.ApproximateReceiveCount ?? "1"),
  }));
  const now = () => new Date();
  return processChecksBatch(checksRecords, {
    depsFor: (project, getRemainingTimeMs) =>
      defaultPostCommitChecksDeps(project, now, getRemainingTimeMs),
    now,
    getRemainingTimeMs: context
      ? () => context.getRemainingTimeInMillis()
      : () => Number.POSITIVE_INFINITY,
    requestId: context?.awsRequestId,
  });
}

function handleHeartbeatEvent(
  records: SqsEventRecord[],
  context?: LambdaContext,
): Promise<HeartbeatBatchResult> {
  const heartbeatRecords: HeartbeatRecord[] = records.map((r) => ({
    messageId: r.messageId,
    receiptHandle: r.receiptHandle,
    body: r.body,
    receiveCount: Number(r.attributes?.ApproximateReceiveCount ?? "1"),
  }));
  const now = () => new Date();
  const queue = getDefaultHeartbeatQueue();
  if (!queue) {
    // Should not happen: a heartbeat is only ever sent once
    // `CHECKS_QUEUE_URL` is configured (`src/fire/heartbeatSeed.ts`'s
    // own guard) — logged only, the same reading `handleMirrorEvent`
    // gives an unconfigured deployment.
    logServiceError(
      "heartbeat-event",
      new Error(
        "heartbeat event received but CHECKS_QUEUE_URL is not configured",
      ),
    );
    return Promise.resolve({
      batchItemFailures: heartbeatRecords.map((r) => ({
        itemIdentifier: r.messageId,
      })),
    });
  }
  return processHeartbeatBatch(heartbeatRecords, {
    depsFor: (project, getRemainingTimeMs) =>
      defaultPostCommitChecksDeps(project, now, getRemainingTimeMs),
    queue,
    visibility: queue,
    recordStore: getDefaultHeartbeatRecordStore(),
    now,
    getRemainingTimeMs: context
      ? () => context.getRemainingTimeInMillis()
      : () => Number.POSITIVE_INFINITY,
    requestId: context?.awsRequestId,
  });
}

async function handleSqsEvent(
  event: SqsEvent,
  context?: LambdaContext,
): Promise<MirrorBatchResult | ChecksBatchResult | HeartbeatBatchResult> {
  const heartbeatRecords: SqsEventRecord[] = [];
  const checksRecords: SqsEventRecord[] = [];
  const mirrorRecords: SqsEventRecord[] = [];
  for (const record of event.Records) {
    if (isHeartbeatMessageBody(record.body)) {
      heartbeatRecords.push(record);
    } else if (isChecksMessageBody(record.body)) {
      checksRecords.push(record);
    } else {
      mirrorRecords.push(record);
    }
  }
  const [heartbeatResult, checksResult, mirrorResult] = await Promise.all([
    heartbeatRecords.length > 0
      ? handleHeartbeatEvent(heartbeatRecords, context)
      : Promise.resolve<HeartbeatBatchResult>({ batchItemFailures: [] }),
    checksRecords.length > 0
      ? handleChecksEvent(checksRecords, context)
      : Promise.resolve<ChecksBatchResult>({ batchItemFailures: [] }),
    mirrorRecords.length > 0
      ? handleMirrorEvent(mirrorRecords)
      : Promise.resolve<MirrorBatchResult>({ batchItemFailures: [] }),
  ]);
  return {
    batchItemFailures: [
      ...heartbeatResult.batchItemFailures,
      ...checksResult.batchItemFailures,
      ...mirrorResult.batchItemFailures,
    ],
  };
}

export async function handler(
  event: LambdaEvent | SqsEvent,
  context?: LambdaContext,
) {
  if (isSqsEvent(event)) {
    return handleSqsEvent(event, context);
  }
  return httpHandler(event, context);
}
