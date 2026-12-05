/**
 * The webhook's signature check (node P2-N025, C5, criterion 18a/b):
 * HMAC-SHA256 over the raw request body with the webhook secret,
 * compared with `timingSafeEqual` — `safeEqual` (src/auth.ts), reused
 * rather than duplicated.
 */

import { createHmac } from "node:crypto";

import { safeEqual } from "../auth.js";

const SIGNATURE_PREFIX = "sha256=";

/** Whether `header` (the request's `X-Hub-Signature-256`) is the
 * HMAC-SHA256 of `rawBody` under `secret`. False for a missing
 * header, one with no `sha256=` prefix, or one that does not match —
 * every case the route answers 401 for, with nothing read or
 * written. */
export function verifySignature(
  secret: string,
  rawBody: string,
  header: string | null | undefined,
): boolean {
  if (!header || !header.startsWith(SIGNATURE_PREFIX)) return false;
  const expected =
    SIGNATURE_PREFIX +
    createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");
  return safeEqual(header, expected);
}
