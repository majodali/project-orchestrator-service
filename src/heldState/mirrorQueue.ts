/**
 * The mirror's queue, SQS-backed: a FIFO queue, `MessageGroupId` the
 * project, so two versions of the same project are never delivered
 * out of order (node P2-N025, C4; template.yaml's `MirrorQueue`).
 * Thin, like its neighbours in this directory.
 */

import {
  ChangeMessageVisibilityCommand,
  SendMessageCommand,
  SQSClient,
} from "@aws-sdk/client-sqs";

import type { MirrorQueue } from "./heldStateStore.js";
import type { MirrorVisibility } from "./mirror.js";

export class SqsMirrorQueue implements MirrorQueue, MirrorVisibility {
  private readonly client: SQSClient;

  constructor(
    private readonly queueUrl: string,
    region: string,
  ) {
    this.client = new SQSClient({ region });
  }

  async enqueue(owner: string, repo: string, version: number): Promise<void> {
    const project = `${owner}/${repo}`;
    await this.client.send(
      new SendMessageCommand({
        QueueUrl: this.queueUrl,
        MessageBody: JSON.stringify({ owner, repo, version }),
        MessageGroupId: project,
        MessageDeduplicationId: `${project}#${version}`,
      }),
    );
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
