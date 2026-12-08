/**
 * The checks queue's send side (node P2-N276, criterion 2): one FIFO
 * message per committed write, naming the sha whose checks are owed,
 * sent on the queue the service already has for the mirror
 * (`HeldStateMirrorQueue`, read here through `CHECKS_QUEUE_URL` —
 * template.yaml adds that name beside `HELD_STATE_QUEUE_URL`, pointing
 * at the same queue). `MessageGroupId` is the project *prefixed*,
 * `checks#<owner>/<repo>`, not the bare project the mirror's own
 * messages use: FIFO serializes one group at a time, so a project's
 * check runs cannot overtake each other, while the mirror's own
 * messages neither wait for a check run nor make one wait.
 *
 * Thin, in the house style of `src/heldState/mirrorQueue.ts`.
 */

import { SendMessageCommand, SQSClient } from "@aws-sdk/client-sqs";

import { logServiceError } from "../model/writeLog.js";

export interface ChecksMessageBody {
  readonly kind: "checks";
  readonly owner: string;
  readonly repo: string;
  readonly sha: string;
  readonly parentSha: string;
  readonly session: string | null;
}

export interface ChecksQueueSender {
  /** Sends one checks message, answering whether it reached the
   * queue. `false` only after the send's own retries are spent
   * (§5): the caller then takes the in-request fallback — never
   * thrown, so a send failure never itself turns a committed write
   * into a tool error. */
  send(body: ChecksMessageBody): Promise<boolean>;
}

/** Three attempts inside one second: the first at once, then after
 * 150 ms and 350 ms (specification §5). */
const RETRY_DELAYS_MS: readonly number[] = [0, 150, 350];

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function groupId(owner: string, repo: string): string {
  return `checks#${owner}/${repo}`;
}

export function deduplicationId(
  owner: string,
  repo: string,
  sha: string,
): string {
  return `checks#${owner}/${repo}#${sha}`;
}

export class SqsChecksQueue implements ChecksQueueSender {
  private readonly client: SQSClient;

  constructor(
    private readonly queueUrl: string,
    region: string,
  ) {
    this.client = new SQSClient({ region });
  }

  async send(body: ChecksMessageBody): Promise<boolean> {
    const command = new SendMessageCommand({
      QueueUrl: this.queueUrl,
      MessageBody: JSON.stringify(body),
      MessageGroupId: groupId(body.owner, body.repo),
      MessageDeduplicationId: deduplicationId(body.owner, body.repo, body.sha),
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
    logServiceError("checks-send", lastErr, { sha: body.sha });
    return false;
  }
}
