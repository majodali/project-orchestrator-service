/**
 * The heartbeat's own re-seed, from the write path (node P2-N293,
 * specification §5, criterion 5): after every committed write,
 * re-seeds the heartbeat when its last recorded tick is absent or
 * older than `HEARTBEAT_STALE_AFTER_SECONDS` (two intervals), so a
 * heartbeat lost for any reason — a killed tick, a redeploy, a
 * project enlisted since the last one — is replaced by the next write
 * rather than staying lost until someone notices, and a project that
 * has never ticked gets one on its first write.
 *
 * Never thrown past `src/stateTools.ts`'s `afterWrite`: a heartbeat
 * failure must never turn a committed write into a tool error, the
 * same rule `sendChecksMessage` already keeps for the checks queue's
 * own send.
 */

import type { HeartbeatQueueSender } from "./heartbeatQueue.js";
import type { HeartbeatRecordStore } from "../marker/s3Heartbeat.js";
import { HEARTBEAT_STALE_AFTER_SECONDS } from "./heartbeatConsumer.js";
import { logServiceError } from "../model/writeLog.js";

export interface HeartbeatSeedDeps {
  queue: HeartbeatQueueSender;
  recordStore: HeartbeatRecordStore;
}

/** Answers whether a heartbeat was sent. A failed read is treated the
 * same as an absent record — sent, the safer of the two guesses, with
 * the error logged only — and the queue's own send never throws
 * either (`HeartbeatQueueSender.send` answers `false` after its own
 * retries are spent), so this never fails the write that called it. */
export async function maybeSeedHeartbeat(
  owner: string,
  repo: string,
  deps: HeartbeatSeedDeps,
  now: () => Date,
): Promise<boolean> {
  let record: { at: string } | null;
  try {
    record = await deps.recordStore.read(owner, repo);
  } catch (err) {
    logServiceError("heartbeat-seed-read", err, {
      project: `${owner}/${repo}`,
    });
    record = null;
  }
  const ageSeconds =
    record === null
      ? Number.POSITIVE_INFINITY
      : (now().getTime() - Date.parse(record.at)) / 1000;
  if (ageSeconds < HEARTBEAT_STALE_AFTER_SECONDS) return false;
  return deps.queue.send({ kind: "heartbeat", owner, repo });
}
