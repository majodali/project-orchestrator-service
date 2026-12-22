/**
 * Production wiring for the heartbeat's queue (node P2-N293): the same
 * `HeldStateMirrorQueue`, read through `CHECKS_QUEUE_URL`
 * (`src/checks/default.ts`'s own `getDefaultChecksQueue`, which this
 * mirrors), and the same `HEARTBEAT_INTERVAL_SECONDS` the consumer
 * buckets its deduplication id by.
 */

import type { MirrorVisibility } from "../heldState/mirror.js";
import { HEARTBEAT_INTERVAL_SECONDS } from "./heartbeatConsumer.js";
import { SqsHeartbeatQueue } from "./heartbeatQueue.js";
import type { HeartbeatQueueSender } from "./heartbeatQueue.js";

function regionFrom(env: NodeJS.ProcessEnv): string {
  return env.AWS_REGION ?? "us-east-1";
}

type HeartbeatQueue = HeartbeatQueueSender & MirrorVisibility;

let cachedQueue: HeartbeatQueue | undefined;
let cachedQueueKey: string | undefined;

/** `undefined` where `CHECKS_QUEUE_URL` is unset or empty, the same
 * reading `getDefaultChecksQueue` gives: every test, every local run,
 * and any deployment that has not taken node P2-N276's template
 * change yet. Also the tick's own `MirrorVisibility`, for sleeping by
 * `extend` (one client, both of the heartbeat's own SQS actions). */
export function getDefaultHeartbeatQueue(
  env: NodeJS.ProcessEnv = process.env,
): HeartbeatQueue | undefined {
  const queueUrl = env.CHECKS_QUEUE_URL;
  if (!queueUrl) return undefined;
  const key = `${queueUrl}|${regionFrom(env)}`;
  if (cachedQueue && cachedQueueKey === key) return cachedQueue;
  cachedQueue = new SqsHeartbeatQueue(
    queueUrl,
    regionFrom(env),
    HEARTBEAT_INTERVAL_SECONDS,
  );
  cachedQueueKey = key;
  return cachedQueue;
}

export function resetDefaultHeartbeatQueueForTests(): void {
  cachedQueue = undefined;
  cachedQueueKey = undefined;
}
