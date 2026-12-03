import { describe, expect, it } from "vitest";

import {
  lastTriagerFireTimestamp,
  parseTriagerJournal,
  triagerFiresInLastDay,
  triagerRetryAfter,
} from "../src/triager/ledger.js";

describe("parseTriagerJournal", () => {
  it("parses triager-fired, triager-429 and triager-no-session lines, skipping the rest", () => {
    const text = [
      JSON.stringify({ ts: "2026-12-01T00:00:00Z", event: "state-written" }),
      JSON.stringify({
        ts: "2026-12-01T01:00:00Z",
        event: "triager-fired",
        events: ["decision-opened"],
        task: "trig_triager",
        session: "session_x",
      }),
      JSON.stringify({
        ts: "2026-12-01T02:00:00Z",
        event: "triager-429",
        task: "trig_triager",
        retryAfter: "2026-12-01T03:00:00Z",
      }),
      JSON.stringify({
        ts: "2026-12-01T04:00:00Z",
        event: "triager-no-session",
        task: "trig_triager",
        reason: "call-failed",
        status: 500,
        detail: "boom",
      }),
      "not json",
      "",
    ].join("\n");
    const parsed = parseTriagerJournal(text);
    expect(parsed.fired).toHaveLength(1);
    expect(parsed.fired[0]).toMatchObject({
      events: ["decision-opened"],
      task: "trig_triager",
      session: "session_x",
    });
    expect(parsed.fire429).toHaveLength(1);
    expect(parsed.fire429[0]).toMatchObject({
      retryAfter: "2026-12-01T03:00:00Z",
    });
    expect(parsed.noSession).toHaveLength(1);
    expect(parsed.noSession[0]).toMatchObject({
      reason: "call-failed",
      status: 500,
    });
  });
});

describe("lastTriagerFireTimestamp / triagerFiresInLastDay / triagerRetryAfter", () => {
  const fired = [
    {
      ts: "2026-12-01T00:00:00Z",
      events: ["decision-opened" as const],
      task: "t",
      session: null,
    },
    {
      ts: "2026-12-01T12:00:00Z",
      events: ["fire-report" as const],
      task: "t",
      session: null,
    },
  ];

  it("answers the latest fire timestamp, or null when none", () => {
    expect(lastTriagerFireTimestamp(fired)).toBe("2026-12-01T12:00:00Z");
    expect(lastTriagerFireTimestamp([])).toBeNull();
  });

  it("counts fires within the last 24 hours of now", () => {
    expect(triagerFiresInLastDay(fired, new Date("2026-12-01T23:00:00Z"))).toBe(
      2,
    );
    expect(triagerFiresInLastDay(fired, new Date("2026-12-03T00:00:00Z"))).toBe(
      0,
    );
  });

  it("answers the latest retry-after for the task, or undefined", () => {
    const fire429 = [
      {
        ts: "2026-12-01T00:00:00Z",
        task: "trig_a",
        retryAfter: "2026-12-01T01:00:00Z",
      },
      {
        ts: "2026-12-01T00:30:00Z",
        task: "trig_a",
        retryAfter: "2026-12-01T02:00:00Z",
      },
      {
        ts: "2026-12-01T00:30:00Z",
        task: "trig_b",
        retryAfter: "2026-12-01T09:00:00Z",
      },
    ];
    expect(triagerRetryAfter(fire429, "trig_a")).toBe("2026-12-01T02:00:00Z");
    expect(triagerRetryAfter(fire429, "trig_c")).toBeUndefined();
  });
});
