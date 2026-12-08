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
 * `aws:sqs`) goes to the mirror consumer; anything else goes to the
 * same Hono app as before this node.
 */

import { handle } from "hono/aws-lambda";
import type { LambdaContext, LambdaEvent } from "hono/aws-lambda";

import { createApp } from "./httpApp.js";
import { getDefaultMirrorDeps } from "./heldState/defaultMirror.js";
import { processMirrorBatch } from "./heldState/mirror.js";
import type { MirrorBatchResult, MirrorRecord } from "./heldState/mirror.js";
import { logServiceError } from "./model/writeLog.js";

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

async function handleMirrorEvent(event: SqsEvent): Promise<MirrorBatchResult> {
  const records: MirrorRecord[] = event.Records.map((r) => ({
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
      batchItemFailures: records.map((r) => ({ itemIdentifier: r.messageId })),
    };
  }
  return processMirrorBatch(records, deps);
}

export async function handler(
  event: LambdaEvent | SqsEvent,
  context?: LambdaContext,
) {
  if (isSqsEvent(event)) {
    return handleMirrorEvent(event);
  }
  return httpHandler(event, context);
}
