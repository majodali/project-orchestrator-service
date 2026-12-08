/**
 * The version marker (node P2-N025, C3; the specification of P2-N025,
 * "C3 — the view off GitHub"): one object per project,
 * `version/<owner>/<repo>.json`, written by the service in the same
 * act as a write (src/model/store.ts) and read by the browser through
 * a presigned GET URL (src/view/routes.ts) instead of
 * `GET /view/<owner>/<repo>/version` — no second API type, no public
 * object, no Lambda call per poll (the plan, decision A7 / D263).
 *
 * `version` is the marker's own field the specification names for C4
 * (the held state's version number); this node writes nothing into
 * it, and reads nothing into it here — `null` until C4 lands.
 *
 * `unexpected` is written two ways: by node P2-N025, C5
 * (src/webhook/route.ts), on a push the service did not make, and by
 * the mirror (src/heldState/mirror.ts; this node, P2-N192, criteria
 * 15 and 16), on a head it did not write itself or a version it could
 * not mirror after its stated retries — the same field, the same
 * shape of "something happened to the record that the service did
 * not do", told apart by `kind`. Either writer reads the marker first
 * and calls `write` with the rest of the fields carried over
 * unchanged, the same pattern `write` always uses: `write` always
 * carries `unexpected` through its `data` argument (`undefined`
 * answers `null` below), so the service's own next ordinary write —
 * the commit that answers the divergence, or simply the next
 * unrelated one — clears whatever either writer set, exactly as the
 * specification's "C5 — GitHub's notifications" asks ("before any
 * write of the service's meets it").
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

/** An unexpected commit (node P2-N025, C5): a push to the default
 * branch that touched an owned path and that the service did not
 * make, noted when the push arrived. */
export interface UnexpectedCommit {
  sha: string;
  at: string;
  paths: readonly string[];
}

/**
 * What the mirror names in `unexpected` when it finds the record it
 * cannot adopt silently (node P2-N192, criteria 15 and 16): a branch
 * head it did not write itself (`kind: "unmirrored-head"`, naming the
 * commit and the paths that moved since `lastMirroredSha`), or a
 * version it could not mirror after the specification's own five
 * retries (`kind: "mirror-failed"`, naming the error instead). Both
 * name the version waiting on it and when the report was made; read
 * back unchanged until a later write replaces it, so every answer in
 * between names the same pending state — the same property
 * `UnexpectedCommit` has beside it, told apart by `kind`, which
 * `UnexpectedCommit` itself does not carry (it names one thing only:
 * a push).
 */
export type MirrorDivergence =
  | {
      kind: "unmirrored-head";
      version: number;
      commit: string;
      paths: string[];
      at: string;
    }
  | {
      kind: "mirror-failed";
      version: number;
      error: string;
      at: string;
    };

export interface VersionMarkerData {
  sha: string;
  writtenAt: string;
  /** The last SHA the service itself wrote, carried unchanged by a
   * C5 write (src/webhook/route.ts) or a mirror divergence write
   * (src/heldState/mirror.ts): one of the two ways the webhook knows
   * a push was its own (the specification of P2-N025, "C5 — GitHub's
   * notifications"). `null` only when the service has never written
   * this project's marker. */
  serviceSha: string | null;
  /** C4's field (node P2-N025, C4; this node, P2-N195): the held
   * state's version for this write, set by `StateStore.attemptHeldFirst`
   * once `takePending` takes it, so the browser's poll sees a pending
   * version even before the mirror makes its commit. Left out by every
   * other write `StateStore` makes, so it answers `null` there as
   * before. */
  version?: number | null;
  /** Set by a C5 write to report an unexpected commit, or by the
   * mirror to report a divergence; left out (not merely `undefined`
   * with no effect) by every write `StateStore` makes, so it always
   * answers `null` there. */
  unexpected?: UnexpectedCommit | MirrorDivergence | null;
}

/** Written by `StateStore` after every commit it makes (P2-N133's
 * `appendJournalLine` included: a journal-only commit still moves the
 * branch head, so the marker still needs to say so), by the webhook
 * route (C5) on an unexpected commit, and by the mirror (P2-N192) on
 * a divergence — the latter two read the marker first
 * (`VersionMarkerReader.read`) and carry its other fields over
 * unchanged, the same pattern either write makes. */
export interface VersionMarkerWriter {
  write(owner: string, repo: string, data: VersionMarkerData): Promise<void>;
}

/** Read by the view's page routes to hand the browser a URL it can
 * poll with no Lambda call (src/view/routes.ts); by the webhook route
 * (C5) to learn the last SHA the service wrote before deciding
 * whether a push was its own; and by the mirror (P2-N192) to carry
 * the marker's other fields over unchanged when it writes a
 * divergence. */
export interface VersionMarkerReader {
  presignedUrl(owner: string, repo: string): Promise<string>;
  /** The marker's current content, read directly rather than through
   * the presigned URL the browser uses. `null` when nothing has been
   * written for this project yet. */
  read(owner: string, repo: string): Promise<StoredVersionMarker | null>;
}

/** The marker object's own shape on disk: `VersionMarkerData` plus
 * `version` (C4's field, `null` until that node lands). */
export interface StoredVersionMarker extends VersionMarkerData {
  version: number | null;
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

  async read(owner: string, repo: string): Promise<StoredVersionMarker | null> {
    let body: string;
    try {
      const res = await this.client.send(
        new GetObjectCommand({
          Bucket: this.bucket,
          Key: markerKey(owner, repo),
        }),
      );
      body = (await res.Body?.transformToString()) ?? "";
    } catch (err) {
      if (err instanceof Error && err.name === "NoSuchKey") return null;
      throw err;
    }
    return JSON.parse(body) as StoredVersionMarker;
  }
}
