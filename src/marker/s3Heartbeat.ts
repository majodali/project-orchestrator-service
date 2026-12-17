/**
 * The heartbeat's own tick record (node P2-N293, specification §5):
 * one object per project, `version/<owner>/<repo>.heartbeat.json`,
 * inside the same `version/*` prefix the version marker's own
 * `ReadWriteVersionMarker` statement already grants `s3:GetObject` and
 * `s3:PutObject` on (template.yaml) — so no new IAM statement.
 *
 * Deliberately not a field on the version marker itself
 * (`src/marker/s3Marker.ts`): `StateStore`'s own marker write composes
 * `{version: null, unexpected: null, ...data}` on every ordinary
 * write, which would drop a field added beside them, and the view
 * fetches that object through a presigned URL and parses it as the
 * marker's own shape. A heartbeat tick is unrelated to either, so it
 * gets its own key instead.
 */

import {
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";

/** The last tick's own time, read back by a write's own seed step. */
export interface HeartbeatTick {
  readonly at: string;
}

/** Read by a write's own seed step (`src/fire/heartbeatSeed.ts`) to
 * decide whether the heartbeat has gone stale, and written by every
 * tick (`src/fire/heartbeatConsumer.ts`), before its fire check runs,
 * so a tick killed inside the check still looks alive to the write
 * path. */
export interface HeartbeatRecordStore {
  read(owner: string, repo: string): Promise<HeartbeatTick | null>;
  write(owner: string, repo: string, at: string): Promise<void>;
}

function heartbeatKey(owner: string, repo: string): string {
  return `version/${owner}/${repo}.heartbeat.json`;
}

export class S3HeartbeatRecordStore implements HeartbeatRecordStore {
  private readonly client: S3Client;

  constructor(
    private readonly bucket: string,
    region: string,
  ) {
    this.client = new S3Client({ region });
  }

  async write(owner: string, repo: string, at: string): Promise<void> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: heartbeatKey(owner, repo),
        Body: JSON.stringify({ at }),
        ContentType: "application/json",
      }),
    );
  }

  async read(owner: string, repo: string): Promise<HeartbeatTick | null> {
    let body: string;
    try {
      const res = await this.client.send(
        new GetObjectCommand({
          Bucket: this.bucket,
          Key: heartbeatKey(owner, repo),
        }),
      );
      body = (await res.Body?.transformToString()) ?? "";
    } catch (err) {
      if (err instanceof Error && err.name === "NoSuchKey") return null;
      throw err;
    }
    return JSON.parse(body) as HeartbeatTick;
  }
}
