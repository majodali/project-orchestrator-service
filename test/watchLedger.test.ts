import { describe, expect, it } from "vitest";

import {
  expiredUnansweredFires,
  liveWatches,
  liveWatchesForSession,
  nextWatchId,
  parseWatchJournal,
  recentlyFired,
  recentlyFiredForSession,
  latestRegisteredMailbox,
  registeredMailboxes,
  registeredMailboxFor,
  wakesPostedToday,
} from "../src/watch/ledger.js";

/** The watch tier's own journal lines (P5-N043, "The records"): the
 * live set is derived by replay, so nothing is added to a node's own
 * record (P2-N081). */

const T0 = new Date("2026-12-02T00:00:00Z");
const SET_LINE = (over: Partial<Record<string, unknown>> = {}) =>
  JSON.stringify({
    ts: "2026-12-01T12:00:00Z",
    event: "watch-set",
    id: "WA-001",
    node: "P5-N001",
    condition: { type: "stage", stages: ["done"] },
    session: "session_abc123def456gh",
    sessionBody: "abc123def456gh",
    mailbox: "majodali/project-orchestrator#149",
    reason: "notify when done",
    expiresAt: "2026-12-02T12:00:00Z",
    repeating: false,
    ...over,
  });

describe("parseWatchJournal", () => {
  it("reads each watch-tier line, skipping everything else", () => {
    const text = [
      '{"ts":"2026-12-01T00:00:00Z","event":"state-written","note":"x"}',
      '{"ts":"2026-12-01T00:00:01Z","event":"mailbox-registered","sessionBody":"abc123def456gh","mailbox":"majodali/project-orchestrator#149"}',
      SET_LINE(),
      '{"ts":"2026-12-01T12:05:00Z","event":"watch-cancelled","id":"WA-002","session":"session_other"}',
      '{"ts":"2026-12-01T12:10:00Z","event":"watch-fired","id":"WA-001","node":"P5-N001","mailbox":"majodali/project-orchestrator#149","cause":"stage reached done"}',
      '{"ts":"2026-12-01T12:11:00Z","event":"watch-unanswered","id":"WA-001","reason":"refused","detail":"HTTP 403"}',
      "not json",
      "",
    ].join("\n");
    const parsed = parseWatchJournal(text);
    expect(parsed.mailboxRegistered).toEqual([
      {
        ts: "2026-12-01T00:00:01Z",
        sessionBody: "abc123def456gh",
        mailbox: "majodali/project-orchestrator#149",
      },
    ]);
    expect(parsed.watchSet).toHaveLength(1);
    expect(parsed.watchSet[0]!.id).toBe("WA-001");
    expect(parsed.watchCancelled).toEqual([
      { ts: "2026-12-01T12:05:00Z", id: "WA-002", session: "session_other" },
    ]);
    expect(parsed.watchFired).toEqual([
      {
        ts: "2026-12-01T12:10:00Z",
        id: "WA-001",
        node: "P5-N001",
        mailbox: "majodali/project-orchestrator#149",
        cause: "stage reached done",
      },
    ]);
    expect(parsed.watchUnanswered).toEqual([
      {
        ts: "2026-12-01T12:11:00Z",
        id: "WA-001",
        reason: "refused",
        detail: "HTTP 403",
      },
    ]);
  });

  it("reads an empty journal as nothing watched", () => {
    expect(parseWatchJournal("")).toEqual({
      mailboxRegistered: [],
      watchSet: [],
      watchCancelled: [],
      watchFired: [],
      watchUnanswered: [],
    });
  });

  it("skips a watch-set line whose condition does not parse", () => {
    const parsed = parseWatchJournal(
      SET_LINE({ condition: { type: "bogus" } }),
    );
    expect(parsed.watchSet).toEqual([]);
  });
});

describe("nextWatchId", () => {
  it("starts at WA-001", () => {
    expect(nextWatchId([])).toBe("WA-001");
  });

  it("is one past the highest number used, never reused", () => {
    const { watchSet } = parseWatchJournal(
      [SET_LINE({ id: "WA-001" }), SET_LINE({ id: "WA-005" })].join("\n"),
    );
    expect(nextWatchId(watchSet)).toBe("WA-006");
  });
});

describe("registeredMailboxFor / registeredMailboxes", () => {
  const text = [
    '{"ts":"2026-12-01T10:00:00Z","event":"mailbox-registered","sessionBody":"bodyone1234567890","mailbox":"majodali/project-orchestrator#149"}',
    '{"ts":"2026-12-01T11:00:00Z","event":"mailbox-registered","sessionBody":"bodyone1234567890","mailbox":"majodali/project-orchestrator#200"}',
    '{"ts":"2026-12-01T10:30:00Z","event":"mailbox-registered","sessionBody":"bodytwo1234567890","mailbox":"majodali/project-orchestrator#150"}',
  ].join("\n");

  it("answers the latest registration for a session body", () => {
    const parsed = parseWatchJournal(text);
    expect(
      registeredMailboxFor(parsed.mailboxRegistered, "bodyone1234567890"),
    ).toBe("majodali/project-orchestrator#200");
    expect(
      registeredMailboxFor(parsed.mailboxRegistered, "bodytwo1234567890"),
    ).toBe("majodali/project-orchestrator#150");
  });

  it("answers null for a session body never registered", () => {
    const parsed = parseWatchJournal(text);
    expect(registeredMailboxFor(parsed.mailboxRegistered, "nobody")).toBeNull();
  });

  it("names every mailbox currently registered, by its latest line only", () => {
    const parsed = parseWatchJournal(text);
    expect(registeredMailboxes(parsed.mailboxRegistered)).toEqual(
      new Set([
        "majodali/project-orchestrator#200",
        "majodali/project-orchestrator#150",
      ]),
    );
  });

  it("answers the single most recently registered mailbox, by any session (P5-N051)", () => {
    const parsed = parseWatchJournal(text);
    expect(latestRegisteredMailbox(parsed.mailboxRegistered)).toBe(
      "majodali/project-orchestrator#200",
    );
  });

  it("answers null when no session has registered a mailbox", () => {
    expect(latestRegisteredMailbox([])).toBeNull();
  });
});

describe("liveWatches", () => {
  it("is live once set, before it fires or expires", () => {
    const parsed = parseWatchJournal(SET_LINE());
    expect(liveWatches(parsed, T0)).toHaveLength(1);
  });

  it("excludes a cancelled watch", () => {
    const text = [
      SET_LINE(),
      '{"ts":"2026-12-01T13:00:00Z","event":"watch-cancelled","id":"WA-001","session":"session_abc123def456gh"}',
    ].join("\n");
    expect(liveWatches(parseWatchJournal(text), T0)).toEqual([]);
  });

  it("excludes an expired watch", () => {
    const parsed = parseWatchJournal(
      SET_LINE({ expiresAt: "2026-12-01T23:00:00Z" }),
    );
    expect(liveWatches(parsed, T0)).toEqual([]);
  });

  it("excludes a fired, non-repeating watch (spent on first fire)", () => {
    const text = [
      SET_LINE(),
      '{"ts":"2026-12-01T12:10:00Z","event":"watch-fired","id":"WA-001","node":"P5-N001","mailbox":"majodali/project-orchestrator#149","cause":"x"}',
    ].join("\n");
    expect(liveWatches(parseWatchJournal(text), T0)).toEqual([]);
  });

  it("keeps a fired, repeating watch live", () => {
    const text = [
      SET_LINE({ repeating: true }),
      '{"ts":"2026-12-01T12:10:00Z","event":"watch-fired","id":"WA-001","node":"P5-N001","mailbox":"majodali/project-orchestrator#149","cause":"x"}',
    ].join("\n");
    expect(liveWatches(parseWatchJournal(text), T0)).toHaveLength(1);
  });

  it("filters to one session body with liveWatchesForSession", () => {
    const parsed = parseWatchJournal(SET_LINE());
    expect(liveWatchesForSession(parsed, "abc123def456gh", T0)).toHaveLength(1);
    expect(liveWatchesForSession(parsed, "someone-else", T0)).toEqual([]);
  });
});

describe("recentlyFired / recentlyFiredForSession", () => {
  it("answers a watch fired within the window, joined to its own setting", () => {
    const text = [
      SET_LINE(),
      '{"ts":"2026-12-01T23:00:00Z","event":"watch-fired","id":"WA-001","node":"P5-N001","mailbox":"majodali/project-orchestrator#149","cause":"stage reached done"}',
    ].join("\n");
    const parsed = parseWatchJournal(text);
    const fired = recentlyFired(parsed, T0);
    expect(fired).toHaveLength(1);
    expect(fired[0]).toMatchObject({
      id: "WA-001",
      cause: "stage reached done",
    });
    expect(recentlyFiredForSession(parsed, "abc123def456gh", T0)).toHaveLength(
      1,
    );
    expect(recentlyFiredForSession(parsed, "someone-else", T0)).toEqual([]);
  });

  it("excludes a fire from more than six hours ago", () => {
    const text = [
      SET_LINE(),
      '{"ts":"2026-12-01T17:00:00Z","event":"watch-fired","id":"WA-001","node":"P5-N001","mailbox":"majodali/project-orchestrator#149","cause":"x"}',
    ].join("\n");
    expect(recentlyFired(parseWatchJournal(text), T0)).toEqual([]);
  });
});

describe("expiredUnansweredFires", () => {
  it("names a fire past its expiry with no unanswered line yet", () => {
    const text = [
      SET_LINE({ expiresAt: "2026-12-01T23:00:00Z" }),
      '{"ts":"2026-12-01T22:00:00Z","event":"watch-fired","id":"WA-001","node":"P5-N001","mailbox":"majodali/project-orchestrator#149","cause":"x"}',
    ].join("\n");
    const fires = expiredUnansweredFires(parseWatchJournal(text), T0);
    expect(fires).toHaveLength(1);
    expect(fires[0]!.id).toBe("WA-001");
  });

  it("excludes a fire already answered unanswered", () => {
    const text = [
      SET_LINE({ expiresAt: "2026-12-01T23:00:00Z" }),
      '{"ts":"2026-12-01T22:00:00Z","event":"watch-fired","id":"WA-001","node":"P5-N001","mailbox":"majodali/project-orchestrator#149","cause":"x"}',
      '{"ts":"2026-12-02T00:00:01Z","event":"watch-unanswered","id":"WA-001","reason":"expired"}',
    ].join("\n");
    expect(expiredUnansweredFires(parseWatchJournal(text), T0)).toEqual([]);
  });

  it("excludes a fire not past its expiry yet", () => {
    const text = [
      SET_LINE(),
      '{"ts":"2026-12-01T12:10:00Z","event":"watch-fired","id":"WA-001","node":"P5-N001","mailbox":"majodali/project-orchestrator#149","cause":"x"}',
    ].join("\n");
    expect(expiredUnansweredFires(parseWatchJournal(text), T0)).toEqual([]);
  });
});

describe("wakesPostedToday", () => {
  it("counts watch-fired lines from today, excluding cap-skipped ones", () => {
    const text = [
      '{"ts":"2026-12-02T01:00:00Z","event":"watch-fired","id":"WA-001","node":"P5-N001","mailbox":"m#1","cause":"x"}',
      '{"ts":"2026-12-02T02:00:00Z","event":"watch-fired","id":"WA-002","node":"P5-N001","mailbox":"m#1","cause":"x"}',
      '{"ts":"2026-12-02T02:00:01Z","event":"watch-unanswered","id":"WA-002","reason":"cap"}',
      '{"ts":"2026-12-01T01:00:00Z","event":"watch-fired","id":"WA-003","node":"P5-N001","mailbox":"m#1","cause":"x"}',
    ].join("\n");
    expect(wakesPostedToday(parseWatchJournal(text), T0)).toBe(1);
  });
});
