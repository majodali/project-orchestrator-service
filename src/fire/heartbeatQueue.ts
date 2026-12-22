/**
 * The heartbeat's send side (node P2-N293, criterion 2): one FIFO
 * message per project, sent on the queue the service already has for
 * the mirror and the checks run (`HeldStateMirrorQueue`, read here
 * through `CHECKS_QUEUE_URL`, the same variable `src/checks/queue.ts`
 * already uses for this same queue). `MessageGroupId` is
 * `heartbeat#<owner>/<repo>` — its own group, so a sleeping heartbeat
 * neither waits behind a checks message or a mirror version nor makes
 * one wait.
 *
 * Thin, in the house style of `src/checks/queue.ts`, which this
 * mirrors down to its three-attempt retry: a send failure here must
 * never turn a committed write, or a tick's own replacement, into a
 * thrown error.
 */

import {
  ChangeMessageVisibilityCommand,
  SendMessageCommand,
  SQSClient,
} from "@aws-sdk/client-sqs";

import { logServiceError } from "../model/writeLog.js";
import type { MirrorVisibility } from "../heldState/mirror.js";

export interface HeartbeatMessageBody {
  readonly kind: "heartbeat";
  readonly owner: string;
  readonly repo: string;
}

export interface HeartbeatQueueSender {
  /** Sends one heartbeat message, answering whether it reached the
   * queue. `false` only after the send's own retries are spent: the
   * write path's seed simply leaves the record stale for the next
   * write to try again, and a tick's own replacement (criterion 4)
   * falls back to sleeping instead of being deleted. */
  send(body: HeartbeatMessageBody): Promise<boolean>;
}

/** Three attempts inside one second, the same schedule
 * `src/checks/queue.ts` uses: the first at once, then after 150 ms and
 * 350 ms. */
const RETRY_DELAYS_MS: readonly number[] = [0, 150, 350];

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function groupId(owner: string, repo: string): string {
  return `heartbeat#${owner}/${repo}`;
}

/** Bucketed by the interval (specification §2): two seeds inside the
 * same `HEARTBEAT_INTERVAL_SECONDS` bucket collapse to one message.
 * SQS's own deduplication window is five minutes, so this only
 * collapses seeds inside that window — a standby left over past it is
 * retired by the receive-count replacement (criterion 4), not by this
 * id. */
export function deduplicationId(
  owner: string,
  repo: string,
  bucket: number,
): string {
  return `heartbeat#${owner}/${repo}#${bucket}`;
}

/** Implements `MirrorVisibility` too (`src/heldState/mirror.ts`), the
 * same interface the mirror consumer's own queue client
 * (`src/heldState/mirrorQueue.ts`) implements beside `MirrorQueue`: a
 * tick sleeps by extending its own message's visibility, the idiom
 * this queue already uses, on the same client as its send side, one
 * SQS client for the heartbeat's two actions rather than two. */
export class SqsHeartbeatQueue
  implements HeartbeatQueueSender, MirrorVisibility
{
  private readonly client: SQSClient;

  constructor(
    private readonly queueUrl: string,
    region: string,
    private readonly intervalSeconds: number,
    private readonly now: () => Date = () => new Date(),
  ) {
    this.client = new SQSClient({ region });
  }

  async send(body: HeartbeatMessageBody): Promise<boolean> {
    const bucket = Math.floor(
      this.now().getTime() / 1000 / this.intervalSeconds,
    );
    const command = new SendMessageCommand({
      QueueUrl: this.queueUrl,
      MessageBody: JSON.stringify(body),
      MessageGroupId: groupId(body.owner, body.repo),
      MessageDeduplicationId: deduplicationId(body.owner, body.repo, bucket),
    });
    let lastErr: unknown;
    for (const wait of RETRY_DELAYS_MS) {
      if (wait > 0) await delay(wait);
      try {
        await this.client.send(command);
        return true;
      } catch (err) {
        lastErr = err;
      }
    }
    logServiceError("heartbeat-send", lastErr, {
      project: `${body.owner}/${body.repo}`,
    });
    return false;
  }

  async extend(receiptHandle: string, seconds: number): Promise<void> {
    await this.client.send(
      new ChangeMessageVisibilityCommand({
        QueueUrl: this.queueUrl,
        ReceiptHandle: receiptHandle,
        VisibilityTimeout: seconds,
      }),
    );
  }
}
