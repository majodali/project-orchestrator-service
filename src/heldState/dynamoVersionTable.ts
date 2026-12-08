/**
 * The held state's version table, DynamoDB-backed (node P2-N025, C4;
 * template.yaml's `HeldStateTable`, partition key `project`). Thin —
 * no retry and no decision lives here, only the three calls
 * `VersionTable` names; `src/heldState/heldStateStore.ts` and
 * `src/heldState/mirror.ts` carry the logic, tested against a fake of
 * that interface (test/support/heldState.ts), the same split
 * `GithubAppGitWriter`/`GitWriter` give the rest of the service.
 */

import {
  ConditionalCheckFailedException,
  DynamoDBClient,
  GetItemCommand,
  UpdateItemCommand,
} from "@aws-sdk/client-dynamodb";

import { HeldStateConflictError } from "./heldStateStore.js";
import type { HeldStateItem, VersionTable } from "./heldStateStore.js";

export class DynamoVersionTable implements VersionTable {
  private readonly client: DynamoDBClient;

  constructor(
    private readonly tableName: string,
    region: string,
  ) {
    this.client = new DynamoDBClient({ region });
  }

  async read(project: string): Promise<HeldStateItem | null> {
    const res = await this.client.send(
      new GetItemCommand({
        TableName: this.tableName,
        Key: { project: { S: project } },
      }),
    );
    if (!res.Item) return null;
    return {
      version: Number(res.Item.version?.N ?? "0"),
      mirroredVersion: Number(res.Item.mirroredVersion?.N ?? "0"),
      lastMirroredSha: res.Item.lastMirroredSha?.S ?? null,
      currentKey: res.Item.currentKey?.S ?? null,
    };
  }

  async take(
    project: string,
    expected: number,
    next: { version: number; sha: string; key: string },
  ): Promise<void> {
    try {
      await this.client.send(
        new UpdateItemCommand({
          TableName: this.tableName,
          Key: { project: { S: project } },
          UpdateExpression:
            "SET version = :v, currentKey = :k, mirroredVersion = :v, lastMirroredSha = :sha",
          ConditionExpression:
            expected === 0
              ? "attribute_not_exists(version)"
              : "version = :expected",
          ExpressionAttributeValues: {
            ":v": { N: String(next.version) },
            ":k": { S: next.key },
            ":sha": { S: next.sha },
            ...(expected === 0 ? {} : { ":expected": { N: String(expected) } }),
          },
        }),
      );
    } catch (err) {
      if (err instanceof ConditionalCheckFailedException) {
        throw new HeldStateConflictError(project, expected);
      }
      throw err;
    }
  }

  async takePending(
    project: string,
    expected: number,
    next: { version: number; key: string },
  ): Promise<void> {
    try {
      await this.client.send(
        new UpdateItemCommand({
          TableName: this.tableName,
          Key: { project: { S: project } },
          UpdateExpression: "SET version = :v, currentKey = :k",
          ConditionExpression:
            expected === 0
              ? "attribute_not_exists(version)"
              : "version = :expected",
          ExpressionAttributeValues: {
            ":v": { N: String(next.version) },
            ":k": { S: next.key },
            ...(expected === 0 ? {} : { ":expected": { N: String(expected) } }),
          },
        }),
      );
    } catch (err) {
      if (err instanceof ConditionalCheckFailedException) {
        throw new HeldStateConflictError(project, expected);
      }
      throw err;
    }
  }

  async markMirrored(
    project: string,
    version: number,
    sha: string,
  ): Promise<void> {
    try {
      await this.client.send(
        new UpdateItemCommand({
          TableName: this.tableName,
          Key: { project: { S: project } },
          UpdateExpression: "SET mirroredVersion = :v, lastMirroredSha = :sha",
          ConditionExpression:
            "attribute_not_exists(mirroredVersion) OR mirroredVersion < :v",
          ExpressionAttributeValues: {
            ":v": { N: String(version) },
            ":sha": { S: sha },
          },
        }),
      );
    } catch (err) {
      if (err instanceof ConditionalCheckFailedException) {
        // Another delivery already caught the item up to this version
        // or beyond — nothing to do, not an error.
        return;
      }
      throw err;
    }
  }
}
