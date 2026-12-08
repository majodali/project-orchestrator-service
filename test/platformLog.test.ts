import { describe, expect, it } from "vitest";

import {
  WITHHELD_UNRECOGNISED_SHAPE,
  maskSecrets,
  parsePlatformLine,
} from "../src/model/platformLog.js";

/**
 * The allowlist of shapes and the masking table, specification of
 * P2-N262 §9: only the platform's own `START`, `END`, `REPORT` and
 * the runtime's own timeout message are ever parsed; the masking
 * table never lets a secret, a token or the account number survive.
 */

describe("parsePlatformLine", () => {
  it("parses a REPORT line's own fields, status included", () => {
    const line =
      "REPORT RequestId: 3f4c4e4b-abcd-1234-efab-1234567890ab\tDuration: 29003.37 ms\tBilled Duration: 29000 ms\tMemory Size: 1024 MB\tMax Memory Used: 255 MB\tStatus: timeout";
    expect(parsePlatformLine(line)).toEqual({
      kind: "report",
      requestId: "3f4c4e4b-abcd-1234-efab-1234567890ab",
      durationMs: 29003.37,
      billedDurationMs: 29000,
      memorySizeMb: 1024,
      maxMemoryUsedMb: 255,
      status: "timeout",
    });
  });

  it("parses an ordinary REPORT line with no Status (criterion 2's 'reports' pattern, not this node's own)", () => {
    const line =
      "REPORT RequestId: 00000000-0000-0000-0000-000000000000\tDuration: 15.26 ms\tBilled Duration: 16 ms\tMemory Size: 1024 MB\tMax Memory Used: 101 MB\tInit Duration: 423.75 ms";
    const parsed = parsePlatformLine(line);
    expect(parsed?.status).toBeNull();
    expect(parsed?.durationMs).toBe(15.26);
  });

  it("parses the runtime's own timeout message to a request identifier alone", () => {
    const line =
      "2026-12-08T04:00:29.001Z\t3f4c4e4b-abcd-1234-efab-1234567890ab\tTask timed out after 29.00 seconds";
    expect(parsePlatformLine(line)).toEqual({
      kind: "task-timed-out",
      requestId: "3f4c4e4b-abcd-1234-efab-1234567890ab",
      durationMs: null,
      billedDurationMs: null,
      memorySizeMb: null,
      maxMemoryUsedMb: null,
      status: null,
    });
  });

  it("parses START and END", () => {
    expect(
      parsePlatformLine(
        "START RequestId: 3f4c4e4b-abcd-1234-efab-1234567890ab Version: $LATEST",
      ),
    ).toMatchObject({
      kind: "start",
      requestId: "3f4c4e4b-abcd-1234-efab-1234567890ab",
    });
    expect(
      parsePlatformLine("END RequestId: 3f4c4e4b-abcd-1234-efab-1234567890ab"),
    ).toMatchObject({
      kind: "end",
      requestId: "3f4c4e4b-abcd-1234-efab-1234567890ab",
    });
  });

  it("answers null for a line matching none of the four shapes — the caller's own signal to withhold it", () => {
    expect(
      parsePlatformLine("a stray console.log of something else"),
    ).toBeNull();
    expect(WITHHELD_UNRECOGNISED_SHAPE).toBe("withheld (unrecognised shape)");
  });
});

describe("maskSecrets", () => {
  it("masks an account number, in plain text and inside an ARN alike", () => {
    expect(maskSecrets("account 123456789012 billed")).toBe(
      "account <account> billed",
    );
    expect(
      maskSecrets(
        "arn:aws:iam::123456789012:role/project-orchestrator-service-deploy",
      ),
    ).toBe("arn:aws:iam::<account>:role/project-orchestrator-service-deploy");
  });

  it("never masks a run of digits that is not exactly 12 long", () => {
    expect(maskSecrets("1234567890123")).toBe("1234567890123");
    expect(maskSecrets("12345678901")).toBe("12345678901");
  });

  it("masks a GitHub token, classic and fine-grained", () => {
    expect(maskSecrets(`token ghp_${"a".repeat(36)}`)).toBe("token <token>");
    expect(maskSecrets(`token github_pat_${"a".repeat(22)}_rest`)).toBe(
      "token <token>",
    );
  });

  it("masks a JWT", () => {
    const jwt =
      "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
    expect(maskSecrets(`Authorization token was ${jwt}`)).not.toContain(jwt);
  });

  it("masks an authorization header's value, keeping the word", () => {
    expect(maskSecrets("Authorization: abc123")).toBe("Authorization <token>");
    expect(maskSecrets("bearer abc123")).toBe("bearer <token>");
  });
});
