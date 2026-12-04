import { describe, expect, it } from "vitest";

import {
  checksDeferredLine,
  checksResumedLine,
  parseChecksLedger,
  pendingDeferredChecks,
} from "../src/model/deferredChecks.js";

/**
 * The deferred-checks ledger (P2-N171, criterion 2): a `checks-deferred`
 * line names what a write's checks could not finish; a `checks-resumed`
 * line closes however much of it a later write's own checks manage.
 */

describe("parseChecksLedger", () => {
  it("parses a checks-deferred line and a checks-resumed line, skipping everything else", () => {
    const text = [
      JSON.stringify({ event: "state-written", ts: "2026-10-30T00:00:00Z" }),
      checksDeferredLine({
        ts: "2026-10-30T00:01:00Z",
        sha: "s1",
        parentSha: "p1",
        session: "session_abc",
        checks: ["watch", "triager"],
      }),
      "not json at all",
      checksResumedLine({
        ts: "2026-10-30T00:02:00Z",
        sha: "s1",
        parentSha: "p1",
        checks: ["watch"],
      }),
    ].join("\n");

    const { deferred, resumed } = parseChecksLedger(text);
    expect(deferred).toEqual([
      {
        ts: "2026-10-30T00:01:00Z",
        sha: "s1",
        parentSha: "p1",
        session: "session_abc",
        checks: ["watch", "triager"],
      },
    ]);
    expect(resumed).toEqual([
      {
        ts: "2026-10-30T00:02:00Z",
        sha: "s1",
        parentSha: "p1",
        checks: ["watch"],
      },
    ]);
  });

  it("skips a checks-deferred line missing a field, or carrying an unknown check kind", () => {
    const text = [
      JSON.stringify({ event: "checks-deferred", ts: "2026-10-30T00:00:00Z" }),
      JSON.stringify({
        event: "checks-deferred",
        ts: "2026-10-30T00:00:00Z",
        sha: "s1",
        parentSha: "p1",
        checks: ["not-a-real-kind"],
      }),
    ].join("\n");
    expect(parseChecksLedger(text).deferred).toEqual([]);
  });

  it("answers empty ledgers for an empty journal", () => {
    expect(parseChecksLedger("")).toEqual({ deferred: [], resumed: [] });
  });
});

describe("pendingDeferredChecks", () => {
  it("answers every deferred check when nothing resumed it yet", () => {
    const { deferred } = parseChecksLedger(
      checksDeferredLine({
        ts: "t1",
        sha: "s1",
        parentSha: "p1",
        session: null,
        checks: ["fire", "watch"],
      }),
    );
    expect(pendingDeferredChecks(deferred, [])).toEqual([
      { sha: "s1", parentSha: "p1", session: null, checks: ["fire", "watch"] },
    ]);
  });

  it("narrows to only the checks a later resumed line of the same sha pair did not cover", () => {
    const deferred = [
      {
        ts: "t1",
        sha: "s1",
        parentSha: "p1",
        session: "sess",
        checks: ["fire", "watch", "triager"] as const,
      },
    ];
    const resumed = [
      { ts: "t2", sha: "s1", parentSha: "p1", checks: ["fire"] as const },
    ];
    expect(pendingDeferredChecks(deferred, resumed)).toEqual([
      {
        sha: "s1",
        parentSha: "p1",
        session: "sess",
        checks: ["watch", "triager"],
      },
    ]);
  });

  it("drops an entry entirely once every one of its checks is resumed", () => {
    const deferred = [
      {
        ts: "t1",
        sha: "s1",
        parentSha: "p1",
        session: null,
        checks: ["watch"] as const,
      },
    ];
    const resumed = [
      { ts: "t2", sha: "s1", parentSha: "p1", checks: ["watch"] as const },
    ];
    expect(pendingDeferredChecks(deferred, resumed)).toEqual([]);
  });

  it("never lets a resumed line for a different sha pair cover an unrelated deferral", () => {
    const deferred = [
      {
        ts: "t1",
        sha: "s1",
        parentSha: "p1",
        session: null,
        checks: ["watch"] as const,
      },
    ];
    const resumed = [
      { ts: "t2", sha: "s2", parentSha: "p2", checks: ["watch"] as const },
    ];
    expect(pendingDeferredChecks(deferred, resumed)).toEqual([
      { sha: "s1", parentSha: "p1", session: null, checks: ["watch"] },
    ]);
  });

  it("keeps the oldest deferral first, in file order", () => {
    const deferred = [
      {
        ts: "t1",
        sha: "older",
        parentSha: "p0",
        session: null,
        checks: ["fire"] as const,
      },
      {
        ts: "t2",
        sha: "newer",
        parentSha: "p1",
        session: null,
        checks: ["fire"] as const,
      },
    ];
    expect(pendingDeferredChecks(deferred, []).map((e) => e.sha)).toEqual([
      "older",
      "newer",
    ]);
  });
});
