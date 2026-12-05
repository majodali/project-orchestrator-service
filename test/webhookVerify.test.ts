import { createHmac } from "node:crypto";

import { describe, expect, it } from "vitest";

import { verifySignature } from "../src/webhook/verify.js";

/**
 * The webhook's signature check (node P2-N025, C5, criterion 18a/b):
 * HMAC-SHA256 over the raw body with the secret, `sha256=`-prefixed,
 * compared in constant time.
 */

const SECRET = "a webhook secret";
const BODY = '{"ref":"refs/heads/main"}';

function sign(secret: string, body: string): string {
  return (
    "sha256=" + createHmac("sha256", secret).update(body, "utf8").digest("hex")
  );
}

describe("verifySignature", () => {
  it("accepts a signature made with the right secret over the exact body", () => {
    expect(verifySignature(SECRET, BODY, sign(SECRET, BODY))).toBe(true);
  });

  it("refuses a missing header", () => {
    expect(verifySignature(SECRET, BODY, undefined)).toBe(false);
    expect(verifySignature(SECRET, BODY, null)).toBe(false);
  });

  it("refuses a header with no sha256= prefix", () => {
    const raw = createHmac("sha256", SECRET).update(BODY, "utf8").digest("hex");
    expect(verifySignature(SECRET, BODY, raw)).toBe(false);
  });

  it("refuses a signature made with the wrong secret", () => {
    expect(verifySignature(SECRET, BODY, sign("the wrong secret", BODY))).toBe(
      false,
    );
  });

  it("refuses a signature made over a different body (a tampered delivery)", () => {
    expect(verifySignature(SECRET, BODY, sign(SECRET, BODY + "tampered"))).toBe(
      false,
    );
  });
});
