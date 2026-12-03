/**
 * The held state's per-version payloads, S3-backed: one object per
 * accepted version, `state/<owner>/<repo>/<version>.json`, in the
 * same bucket C3's version marker uses (src/marker/s3Marker.ts;
 * D243's "the same bucket serves C3's version marker"). Thin, like
 * `DynamoVersionTable` beside it: no decision lives here.
 */

import {
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";

import type {
  HeldVersionPayload,
  VersionObjectReader,
  VersionObjectWriter,
} from "./heldStateStore.js";

function versionKey(owner: string, repo: string, version: number): string {
  return `state/${owner}/${repo}/${version}.json`;
}

export class S3VersionObjectStore
  implements VersionObjectWriter, VersionObjectReader
{
  private readonly client: S3Client;

  constructor(
    private readonly bucket: string,
    region: string,
  ) {
    this.client = new S3Client({ region });
  }

  async putVersion(
    owner: string,
    repo: string,
    version: number,
    body: string,
  ): Promise<void> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: versionKey(owner, repo, version),
        Body: body,
        ContentType: "application/json",
      }),
    );
  }

  async getVersion(
    owner: string,
    repo: string,
    version: number,
  ): Promise<HeldVersionPayload> {
    const res = await this.client.send(
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: versionKey(owner, repo, version),
      }),
    );
    const text = await res.Body!.transformToString("utf-8");
    return JSON.parse(text) as HeldVersionPayload;
  }
}
