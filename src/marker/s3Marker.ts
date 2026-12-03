/**
 * The version marker (node P2-N025, C3; the specification of P2-N025,
 * "C3 — the view off GitHub"): one object per project,
 * `version/<owner>/<repo>.json`, written by the service in the same
 * act as a write (src/model/store.ts) and read by the browser through
 * a presigned GET URL (src/view/routes.ts) instead of
 * `GET /view/<owner>/<repo>/version` — no second API type, no public
 * object, no Lambda call per poll (the plan, decision A7 / D263).
 *
 * `version` and `unexpected` are the marker's own fields the
 * specification names for C4 (the held state's version number) and
 * C5 (a push the service did not make); this node writes neither, and
 * reads nothing into them here — `null` until those nodes land.
 */

import {
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

/** How long a minted presigned URL stays good for (ask A7). Chosen
 * well under a Lambda execution role's own credential lifetime, which
 * bounds how long any signature made with those credentials can stay
 * valid regardless of what is asked for here. A page kept open longer
 * than this sees its marker fetch answer 403 once and falls back to
 * polling `/view/<owner>/<repo>/version` for the rest of that page's
 * life (src/view/appScript.ts) — the one case criterion 6's "zero"
 * target does not cover, by the design's own admission ("Later: a
 * push connection in place of polling ... not specified here"). */
export const MARKER_URL_EXPIRES_SECONDS = 3600;

export interface VersionMarkerData {
  sha: string;
  writtenAt: string;
  serviceSha: string;
}

/** Written by `StateStore` after every commit it makes (P2-N133's
 * `appendJournalLine` included: a journal-only commit still moves the
 * branch head, so the marker still needs to say so). */
export interface VersionMarkerWriter {
  write(owner: string, repo: string, data: VersionMarkerData): Promise<void>;
}

/** Read by the view's page routes to hand the browser a URL it can
 * poll with no Lambda call (src/view/routes.ts). */
export interface VersionMarkerReader {
  presignedUrl(owner: string, repo: string): Promise<string>;
}

export type VersionMarker = VersionMarkerWriter & VersionMarkerReader;

function markerKey(owner: string, repo: string): string {
  return `version/${owner}/${repo}.json`;
}

/** The S3 origin a presigned URL for this bucket is served from —
 * what the view's Content-Security-Policy must add to `connect-src`
 * for the browser's own direct fetch of it to be allowed
 * (src/view/html.ts, src/view/routes.ts). Virtual-hosted-style, the
 * same shape the SDK itself signs against. */
export function s3Origin(bucket: string, region: string): string {
  return `https://${bucket}.s3.${region}.amazonaws.com`;
}

export class S3VersionMarker implements VersionMarker {
  private readonly client: S3Client;

  constructor(
    private readonly bucket: string,
    region: string,
  ) {
    this.client = new S3Client({ region });
  }

  async write(
    owner: string,
    repo: string,
    data: VersionMarkerData,
  ): Promise<void> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: markerKey(owner, repo),
        Body: JSON.stringify({
          version: null,
          unexpected: null,
          ...data,
        }),
        ContentType: "application/json",
      }),
    );
  }

  async presignedUrl(owner: string, repo: string): Promise<string> {
    return getSignedUrl(
      this.client,
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: markerKey(owner, repo),
      }),
      { expiresIn: MARKER_URL_EXPIRES_SECONDS },
    );
  }
}
