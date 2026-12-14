import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  activePreviewReservation,
  answeredFires,
  lastLineDecisionClose,
  lastStateWriteTimestampsByTask,
  latestFireFor,
  matchFiredFor,
  parseDecisionCloses,
  parseJournal,
  parseTaskOpens,
  sessionBody,
  type FiredSessionLine,
  type PreviewReservedLine,
  type TaskOpenLine,
} from "../src/fire/ledger.js";

/** The fire ledger's two line shapes in `orchestration/journal.jsonl`
 * (P2-N048, design 3), alongside the store's own `state-written`
 * lines, which this parser ignores. */
describe("parseJournal", () => {
  it("reads fired, fire-429 and fired-session lines, skipping everything else", () => {
    const text = [
      '{"ts":"2026-11-20T10:00:00Z","event":"state-written","task":"T100","node":"P1-N001","note":"x"}',
      '{"ts":"2026-11-20T10:00:01Z","event":"fired","node":"P1-N002","step":"execute","task":"trig_impl","session":"session_abc"}',
      '{"ts":"2026-11-20T10:00:01Z","event":"fired-session","node":"P1-N002","step":"execute","task":"trig_impl","sessionId":"session_fired","sessionUrl":"https://claude.ai/code/session_fired"}',
      '{"ts":"2026-11-20T10:00:02Z","event":"fire-429","task":"trig_impl","retryAfter":"2026-11-20T11:00:00Z"}',
      "not json at all",
      "",
      '{"ts":"2026-11-20T10:00:03Z","event":"fired","node":"P1-N003","step":"plan"}',
    ].join("\n");

    const { fired, fire429, firedSession } = parseJournal(text);
    expect(fired).toEqual([
      {
        ts: "2026-11-20T10:00:01Z",
        node: "P1-N002",
        step: "execute",
        task: "trig_impl",
        session: "session_abc",
      },
    ]);
    expect(fire429).toEqual([
      {
        ts: "2026-11-20T10:00:02Z",
        task: "trig_impl",
        retryAfter: "2026-11-20T11:00:00Z",
      },
    ]);
    expect(firedSession).toEqual([
      {
        ts: "2026-11-20T10:00:01Z",
        node: "P1-N002",
        step: "execute",
        task: "trig_impl",
        sessionId: "session_fired",
        sessionUrl: "https://claude.ai/code/session_fired",
      },
    ]);
  });

  it("reads offeredForSeconds on a fired line when present, and accepts one without it (node P2-N293, criterion 8)", () => {
    const text = [
      '{"ts":"2026-12-08T22:15:55Z","event":"fired","node":"P2-N289","step":"execute","task":"trig_impl","session":"the heartbeat","offeredForSeconds":17382}',
      '{"ts":"2026-11-20T10:00:01Z","event":"fired","node":"P1-N002","step":"execute","task":"trig_impl","session":"session_abc"}',
    ].join("\n");
    const { fired } = parseJournal(text);
    expect(fired).toHaveLength(2);
    expect(fired[0]!.offeredForSeconds).toBe(17382);
    expect(fired[1]!.offeredForSeconds).toBeUndefined();
  });

  it("never counts a watch-fired line a bare fire attempt (P5-N043, criterion 10)", () => {
    const text = [
      '{"ts":"2026-12-02T00:00:00Z","event":"watch-fired","id":"WA-001","node":"P5-N001","mailbox":"m#1","cause":"x"}',
      '{"ts":"2026-12-02T00:05:00Z","event":"watch-fired","id":"WA-002","node":"P5-N001","mailbox":"m#1","cause":"y"}',
    ].join("\n");
    expect(parseJournal(text).fired).toEqual([]);
  });

  it("reads an empty journal as nothing fired", () => {
    expect(parseJournal("")).toEqual({
      fired: [],
      fire429: [],
      firedSession: [],
      fireNoSession: [],
      mergeWatchOpens: [],
      mergeWatchCloses: [],
      previewReserved: [],
      previewReleased: [],
      deploymentWaitOpens: [],
      deploymentWaitCloses: [],
    });
  });

  it("reads a fire-no-session line, call-failed and no-session-id alike (P2-N154)", () => {
    const text = [
      JSON.stringify({
        ts: "2026-12-02T05:29:26Z",
        event: "fire-no-session",
        node: "P2-N152",
        step: "verify",
        task: "trig_impl",
        reason: "call-failed",
        status: 503,
        detail: "Service Unavailable",
      }),
      JSON.stringify({
        ts: "2026-12-02T06:00:00Z",
        event: "fire-no-session",
        node: "P2-N153",
        step: "execute",
        task: "trig_impl",
        reason: "no-session-id",
        status: null,
        detail: "the endpoint answered with no session identifier",
      }),
    ].join("\n");

    const { fireNoSession } = parseJournal(text);
    expect(fireNoSession).toEqual([
      {
        ts: "2026-12-02T05:29:26Z",
        node: "P2-N152",
        step: "verify",
        task: "trig_impl",
        reason: "call-failed",
        status: 503,
        detail: "Service Unavailable",
      },
      {
        ts: "2026-12-02T06:00:00Z",
        node: "P2-N153",
        step: "execute",
        task: "trig_impl",
        reason: "no-session-id",
        status: null,
        detail: "the endpoint answered with no session identifier",
      },
    ]);
  });

  it("skips a fire-no-session line with a malformed reason or status", () => {
    const text = [
      JSON.stringify({
        ts: "2026-12-02T05:29:26Z",
        event: "fire-no-session",
        node: "P2-N152",
        step: "verify",
        task: "trig_impl",
        reason: "something-else",
        status: null,
        detail: "x",
      }),
      JSON.stringify({
        ts: "2026-12-02T05:29:26Z",
        event: "fire-no-session",
        node: "P2-N152",
        step: "verify",
        task: "trig_impl",
        reason: "call-failed",
        status: "503",
        detail: "x",
      }),
    ].join("\n");
    expect(parseJournal(text).fireNoSession).toEqual([]);
  });

  it("skips a fired-session line missing a field either shape needs", () => {
    const { firedSession } = parseJournal(
      '{"ts":"2026-11-20T10:00:01Z","event":"fired-session","node":"P1-N002","step":"execute","task":"trig_impl","sessionId":"session_fired"}',
    );
    expect(firedSession).toEqual([]);
  });

  it("defaults a fired line's session to null when absent", () => {
    const { fired } = parseJournal(
      '{"ts":"2026-11-20T10:00:03Z","event":"fired","node":"P1-N003","step":"plan","task":"trig_x"}',
    );
    expect(fired[0]?.session).toBeNull();
  });

  it("reads a merge-watch-failed close's failing checks when present (P2-N080, C2)", () => {
    const line = JSON.stringify({
      ts: "2026-11-27T11:22:31Z",
      event: "merge-watch-failed",
      repository: "majodali/project-orchestrator-service",
      sha: "1".repeat(40),
      decision: "D200",
      failing: [
        { name: "CI", detailsUrl: "https://github.com/x/y/actions/runs/1" },
        { name: "lint", detailsUrl: null },
      ],
    });
    const { mergeWatchCloses } = parseJournal(line);
    expect(mergeWatchCloses).toEqual([
      {
        ts: "2026-11-27T11:22:31Z",
        event: "merge-watch-failed",
        repository: "majodali/project-orchestrator-service",
        sha: "1".repeat(40),
        decision: "D200",
        failing: [
          { name: "CI", detailsUrl: "https://github.com/x/y/actions/runs/1" },
          { name: "lint", detailsUrl: null },
        ],
      },
    ]);
  });

  it("omits failing from a close line where it is present but malformed", () => {
    const line = JSON.stringify({
      ts: "2026-11-27T11:22:31Z",
      event: "merge-watch-failed",
      repository: "majodali/project-orchestrator-service",
      sha: "1".repeat(40),
      decision: "D200",
      failing: ["CI"],
    });
    const { mergeWatchCloses } = parseJournal(line);
    expect(mergeWatchCloses[0]).not.toHaveProperty("failing");
  });

  it("reads preview-reserved and preview-released lines (P2-N194, section 1)", () => {
    const text = [
      JSON.stringify({
        ts: "2026-12-03T10:00:00Z",
        event: "preview-reserved",
        repository: "majodali/project-orchestrator-service",
        pr: "majodali/project-orchestrator-service#200",
        node: "P2-N127",
        task: "T717",
        session: "session_abc",
      }),
      JSON.stringify({
        ts: "2026-12-03T10:05:00Z",
        event: "preview-released",
        repository: "majodali/project-orchestrator-service",
        task: "T717",
      }),
    ].join("\n");
    const { previewReserved, previewReleased } = parseJournal(text);
    expect(previewReserved).toEqual([
      {
        ts: "2026-12-03T10:00:00Z",
        repository: "majodali/project-orchestrator-service",
        pr: "majodali/project-orchestrator-service#200",
        node: "P2-N127",
        task: "T717",
        session: "session_abc",
      },
    ]);
    expect(previewReleased).toEqual([
      {
        ts: "2026-12-03T10:05:00Z",
        repository: "majodali/project-orchestrator-service",
        task: "T717",
      },
    ]);
  });

  it("defaults a preview-reserved line's session to null when absent", () => {
    const { previewReserved } = parseJournal(
      JSON.stringify({
        ts: "2026-12-03T10:00:00Z",
        event: "preview-reserved",
        repository: "majodali/project-orchestrator-service",
        pr: "majodali/project-orchestrator-service#200",
        node: "P2-N127",
        task: "T717",
      }),
    );
    expect(previewReserved[0]?.session).toBeNull();
  });

  it("skips a preview-reserved or preview-released line missing a field, never guessing at it", () => {
    const text = [
      JSON.stringify({
        ts: "2026-12-03T10:00:00Z",
        event: "preview-reserved",
        repository: "majodali/project-orchestrator-service",
        node: "P2-N127",
        task: "T717",
        // no pr
      }),
      JSON.stringify({
        ts: "2026-12-03T10:00:00Z",
        event: "preview-released",
        repository: "majodali/project-orchestrator-service",
        // no task
      }),
    ].join("\n");
    const { previewReserved, previewReleased } = parseJournal(text);
    expect(previewReserved).toEqual([]);
    expect(previewReleased).toEqual([]);
  });
});

/** The stack's holder, derived from the journal's two line types
 * alone plus the state's own open tasks (P2-N194, section 1, F1):
 * never the latest line, the earliest one still standing. */
describe("activePreviewReservation (P2-N194, F1)", () => {
  const REPO = "majodali/project-orchestrator-service";
  const openTasks = new Set(["T001", "T002"]);

  function reserved(task: string, ts: string): PreviewReservedLine {
    return {
      ts,
      repository: REPO,
      pr: `${REPO}#1`,
      node: "P2-N001",
      task,
      session: "session_abc",
    };
  }

  it("is null for a free stack: no preview-reserved line at all", () => {
    expect(activePreviewReservation([], [], REPO, openTasks)).toBeNull();
  });

  it("is the one preview-reserved line whose task is open and unreleased", () => {
    const line = reserved("T001", "2026-12-03T10:00:00Z");
    expect(activePreviewReservation([line], [], REPO, openTasks)).toEqual(line);
  });

  it("is null once a preview-released line names the same repository and task", () => {
    const line = reserved("T001", "2026-12-03T10:00:00Z");
    const release = {
      ts: "2026-12-03T10:05:00Z",
      repository: REPO,
      task: "T001",
    };
    expect(
      activePreviewReservation([line], [release], REPO, openTasks),
    ).toBeNull();
  });

  it("is null once the holder's task is no longer open, with no release line needed (F1: every close status frees it)", () => {
    const line = reserved("T003", "2026-12-03T10:00:00Z");
    expect(activePreviewReservation([line], [], REPO, openTasks)).toBeNull();
  });

  it("is the earliest unreleased, open-task line, regardless of array order", () => {
    const early = reserved("T001", "2026-12-03T09:00:00Z");
    const late = reserved("T002", "2026-12-03T10:00:00Z");
    expect(
      activePreviewReservation([late, early], [], REPO, openTasks),
    ).toEqual(early);
  });

  it("breaks a tie on identical ts by the lower task number", () => {
    const t1 = reserved("T001", "2026-12-03T10:00:00Z");
    const t2 = reserved("T002", "2026-12-03T10:00:00Z");
    expect(activePreviewReservation([t2, t1], [], REPO, openTasks)).toEqual(t1);
  });

  it("never matches another repository's lines", () => {
    const line = reserved("T001", "2026-12-03T10:00:00Z");
    expect(
      activePreviewReservation([line], [], "majodali/other", openTasks),
    ).toBeNull();
  });

  it("a reservation released, then re-reserved by another task at a later ts, is held by the new reservation", () => {
    const first = reserved("T001", "2026-12-03T10:00:00Z");
    const release = {
      ts: "2026-12-03T10:05:00Z",
      repository: REPO,
      task: "T001",
    };
    const second = reserved("T002", "2026-12-03T10:06:00Z");
    expect(
      activePreviewReservation([first, second], [release], REPO, openTasks),
    ).toEqual(second);
  });
});

/** The `decision_close` lines the fire check's recovery rule reads
 * back (P2-N082, criterion 1 and 4), alongside the store's own
 * `state-written` lines for an ordinary task close, which neither
 * function treats as one. */
describe("parseDecisionCloses", () => {
  it("reads every decision_close line's ts, node, decision id and answer", () => {
    const text = [
      '{"ts":"2026-11-27T09:05:41Z","event":"fired","node":"P2-N033","step":"execute","task":"trig_impl"}',
      '{"ts":"2026-11-27T11:06:20Z","event":"state-written","task":"T001","node":"P2-N033","note":"task_open T001 on P2-N033, execute"}',
      '{"ts":"2026-11-27T11:22:31Z","event":"state-written","task":null,"node":"P2-N033","note":"decision_close D173: acknowledge"}',
      '{"ts":"2026-11-27T12:00:00Z","event":"state-written","task":null,"node":"P2-N033","note":"decision_close D175: fire it by hand with Run now"}',
    ].join("\n");
    expect(parseDecisionCloses(text)).toEqual([
      {
        ts: "2026-11-27T11:22:31Z",
        node: "P2-N033",
        decisionId: "D173",
        chosen: "acknowledge",
      },
      {
        ts: "2026-11-27T12:00:00Z",
        node: "P2-N033",
        decisionId: "D175",
        chosen: "fire it by hand with Run now",
      },
    ]);
  });

  it("reads none from an empty journal or one with no decision_close line", () => {
    expect(parseDecisionCloses("")).toEqual([]);
    expect(
      parseDecisionCloses(
        '{"ts":"2026-11-20T10:00:00Z","event":"state-written","task":"T001","node":"P1-N001","note":"task_open T001 on P1-N001, execute"}',
      ),
    ).toEqual([]);
  });
});

describe("lastLineDecisionClose", () => {
  it("reads the journal's last line when it is a decision_close", () => {
    const text = [
      '{"ts":"2026-11-27T09:05:41Z","event":"fired","node":"P2-N033","step":"execute","task":"trig_impl"}',
      '{"ts":"2026-11-27T11:22:31Z","event":"state-written","task":null,"node":"P2-N033","note":"decision_close D173: acknowledge"}',
    ].join("\n");
    expect(lastLineDecisionClose(text)).toEqual({
      ts: "2026-11-27T11:22:31Z",
      node: "P2-N033",
      decisionId: "D173",
      chosen: "acknowledge",
    });
  });

  it("reads null when the last line is something else, or the journal is empty", () => {
    expect(lastLineDecisionClose("")).toBeNull();
    const text = [
      '{"ts":"2026-11-27T11:22:31Z","event":"state-written","task":null,"node":"P2-N033","note":"decision_close D173: acknowledge"}',
      '{"ts":"2026-11-27T11:22:40Z","event":"fired","node":"P2-N033","step":"execute","task":"trig_impl"}',
    ].join("\n");
    expect(lastLineDecisionClose(text)).toBeNull();
  });
});

/** The node a fired session is offered (P2-N122): the fired session's
 * own claim, read back from the store's `state-written` lines (F1),
 * and the session identifier matching that ties a `fired-session`
 * line to it (criteria 1 to 4). */
describe("parseTaskOpens", () => {
  it("reads every task_open line's ts, task, node and session, and skips a decision_close and non-JSON line", () => {
    const text = [
      '{"ts":"2026-12-01T18:56:55Z","event":"state-written","task":"T436","node":"P2-N122","session":"session_015Vm2MtcJx2K6vDV2PZBqyn","note":"task_open T436 on P2-N122, execute"}',
      '{"ts":"2026-12-01T18:57:00Z","event":"state-written","task":null,"node":"P2-N122","note":"decision_close D173: acknowledge"}',
      "not json at all",
      "",
    ].join("\n");
    expect(parseTaskOpens(text)).toEqual([
      {
        ts: "2026-12-01T18:56:55Z",
        task: "T436",
        node: "P2-N122",
        session: "session_015Vm2MtcJx2K6vDV2PZBqyn",
      },
    ]);
  });

  it("reads a claim's session as null when it carries none", () => {
    const text =
      '{"ts":"2026-12-01T18:56:55Z","event":"state-written","task":"T436","node":"P2-N122","note":"task_open T436 on P2-N122, execute"}';
    expect(parseTaskOpens(text)).toEqual([
      {
        ts: "2026-12-01T18:56:55Z",
        task: "T436",
        node: "P2-N122",
        session: null,
      },
    ]);
  });
});

describe("lastStateWriteTimestampsByTask (P2-N211, criterion 1)", () => {
  it("keeps the latest state-written timestamp for each task named at the top level", () => {
    const text = [
      '{"ts":"2026-12-01T18:56:55Z","event":"state-written","task":"T436","node":"P2-N122","note":"task_open T436 on P2-N122, execute"}',
      '{"ts":"2026-12-01T19:30:00Z","event":"state-written","task":"T436","node":"P2-N122","note":"node_update P2-N122"}',
      '{"ts":"2026-12-01T18:00:00Z","event":"state-written","task":"T437","node":"P2-N999","note":"task_open T437 on P2-N999, execute"}',
      "not json",
      "",
    ].join("\n");
    expect(lastStateWriteTimestampsByTask(text)).toEqual(
      new Map([
        ["T436", "2026-12-01T19:30:00Z"],
        ["T437", "2026-12-01T18:00:00Z"],
      ]),
    );
  });

  it("skips a state-written line with no task (a plan-level write)", () => {
    const text =
      '{"ts":"2026-12-01T18:57:00Z","event":"state-written","task":null,"node":"P2-N122","note":"decision_close D173: acknowledge"}';
    expect(lastStateWriteTimestampsByTask(text)).toEqual(new Map());
  });

  it("ignores a watch-tier line, which carries no state-written event", () => {
    const text =
      '{"ts":"2026-12-01T18:57:00Z","event":"watch-fired","id":"WA-001","node":"P2-N122","mailbox":"x/y#1","cause":"quiet for 60 minutes"}';
    expect(lastStateWriteTimestampsByTask(text)).toEqual(new Map());
  });
});

describe("sessionBody", () => {
  it("answers the text after the last underscore when it is 16 or more letters and digits", () => {
    expect(sessionBody("cse_015Vm2MtBkbHdt6MRTLXRD9J")).toBe(
      "015Vm2MtBkbHdt6MRTLXRD9J",
    );
    expect(sessionBody("session_015Vm2MtcJx2K6vDV2PZBqyn")).toBe(
      "015Vm2MtcJx2K6vDV2PZBqyn",
    );
    expect(sessionBody("claude-code-session_015Vm2MtcJx2K6vDV2PZBqyn")).toBe(
      "015Vm2MtcJx2K6vDV2PZBqyn",
    );
    expect(sessionBody("015Vm2MtcJx2K6vDV2PZBqyn")).toBe(
      "015Vm2MtcJx2K6vDV2PZBqyn",
    );
  });

  it("answers null for a label such as scheduled-implementer-P2-N104", () => {
    expect(sessionBody("scheduled-implementer-P2-N104")).toBeNull();
  });
});

describe("matchFiredFor", () => {
  const FIRED_SESSION: FiredSessionLine[] = [
    {
      ts: "2026-12-01T18:56:09Z",
      node: "P2-N122",
      step: "execute",
      task: "trig_impl",
      sessionId: "cse_015Vm2MtBkbHdt6MRTLXRD9J",
      sessionUrl: "https://claude.ai/code/session_015Vm2MtBkbHdt6MRTLXRD9J",
    },
  ];
  const NOW = new Date("2026-12-01T20:00:00Z"); // under 6 hours later

  it("matches the latest fired-session line by session body, within the window", () => {
    expect(
      matchFiredFor(FIRED_SESSION, "session_015Vm2MtBkbHdt6MRTLXRD9J", NOW),
    ).toEqual(FIRED_SESSION[0]);
  });

  it("answers null when the session is absent, unmatched, or the window has passed", () => {
    expect(matchFiredFor(FIRED_SESSION, undefined, NOW)).toBeNull();
    expect(
      matchFiredFor(FIRED_SESSION, "session_someOtherSessionBody0", NOW),
    ).toBeNull();
    expect(
      matchFiredFor(FIRED_SESSION, "scheduled-implementer-P2-N104", NOW),
    ).toBeNull();
    expect(
      matchFiredFor(
        FIRED_SESSION,
        "session_015Vm2MtBkbHdt6MRTLXRD9J",
        new Date("2026-12-02T01:00:00Z"), // just over 6 hours later
      ),
    ).toBeNull();
  });

  it("answers the latest of two matching lines", () => {
    const earlier: FiredSessionLine = {
      ...FIRED_SESSION[0]!,
      ts: "2026-12-01T18:00:00Z",
    };
    const later: FiredSessionLine = {
      ...FIRED_SESSION[0]!,
      ts: "2026-12-01T19:00:00Z",
    };
    expect(
      matchFiredFor([earlier, later], "session_015Vm2MtBkbHdt6MRTLXRD9J", NOW),
    ).toEqual(later);
  });
});

/** Node P5-N100, criterion 3: the view's panel reads this back to
 * show, beside a currently offered step, when the service fired it
 * and either the session it started or that none did. */
describe("latestFireFor", () => {
  function journalWith(partial: Partial<ReturnType<typeof parseJournal>>) {
    return {
      fired: [],
      fire429: [],
      firedSession: [],
      fireNoSession: [],
      mergeWatchOpens: [],
      mergeWatchCloses: [],
      previewReserved: [],
      previewReleased: [],
      ...partial,
    };
  }

  it("answers null when no fired line names this node and step", () => {
    expect(latestFireFor(journalWith({}), "P1-N001", "execute")).toBeNull();
  });

  it("pairs the latest fired line with its own fired-session line", () => {
    const journal = journalWith({
      fired: [
        {
          ts: "2026-12-01T18:00:00Z",
          node: "P1-N001",
          step: "execute",
          task: "trig_impl",
          session: null,
        },
      ],
      firedSession: [
        {
          ts: "2026-12-01T18:00:00Z",
          node: "P1-N001",
          step: "execute",
          task: "trig_impl",
          sessionId: "session_abc",
          sessionUrl: "https://claude.ai/code/session_abc",
        },
      ],
    });
    expect(latestFireFor(journal, "P1-N001", "execute")).toEqual({
      ts: "2026-12-01T18:00:00Z",
      task: "trig_impl",
      session: {
        id: "session_abc",
        url: "https://claude.ai/code/session_abc",
      },
      noSession: null,
    });
  });

  it("pairs the latest fired line with its own fire-no-session line", () => {
    const journal = journalWith({
      fired: [
        {
          ts: "2026-12-01T18:00:00Z",
          node: "P1-N001",
          step: "execute",
          task: "trig_impl",
          session: null,
        },
      ],
      fireNoSession: [
        {
          ts: "2026-12-01T18:00:00Z",
          node: "P1-N001",
          step: "execute",
          task: "trig_impl",
          reason: "no-session-id",
          status: null,
          detail: "the endpoint answered with no session identifier",
        },
      ],
    });
    expect(latestFireFor(journal, "P1-N001", "execute")).toEqual({
      ts: "2026-12-01T18:00:00Z",
      task: "trig_impl",
      session: null,
      noSession: {
        reason: "no-session-id",
        status: null,
        detail: "the endpoint answered with no session identifier",
      },
    });
  });

  it("reads only the latest fire for this node and step, not an earlier one", () => {
    const journal = journalWith({
      fired: [
        {
          ts: "2026-12-01T18:00:00Z",
          node: "P1-N001",
          step: "execute",
          task: "trig_impl",
          session: null,
        },
        {
          ts: "2026-12-01T19:00:00Z",
          node: "P1-N001",
          step: "execute",
          task: "trig_impl",
          session: null,
        },
      ],
      fireNoSession: [
        {
          ts: "2026-12-01T18:00:00Z",
          node: "P1-N001",
          step: "execute",
          task: "trig_impl",
          reason: "call-failed",
          status: 500,
          detail: "boom",
        },
      ],
      firedSession: [
        {
          ts: "2026-12-01T19:00:00Z",
          node: "P1-N001",
          step: "execute",
          task: "trig_impl",
          sessionId: "session_def",
          sessionUrl: "https://claude.ai/code/session_def",
        },
      ],
    });
    const outcome = latestFireFor(journal, "P1-N001", "execute");
    expect(outcome?.ts).toBe("2026-12-01T19:00:00Z");
    expect(outcome?.session?.id).toBe("session_def");
  });

  it("answers null when the latest fire's own call answer has not landed yet", () => {
    const journal = journalWith({
      fired: [
        {
          ts: "2026-12-01T18:00:00Z",
          node: "P1-N001",
          step: "execute",
          task: "trig_impl",
          session: null,
        },
      ],
    });
    expect(latestFireFor(journal, "P1-N001", "execute")).toBeNull();
  });
});

describe("answeredFires", () => {
  const FIRE: FiredSessionLine = {
    ts: "2026-12-01T18:56:09Z",
    node: "P2-N122",
    step: "execute",
    task: "trig_impl",
    sessionId: "cse_015Vm2MtBkbHdt6MRTLXRD9J",
    sessionUrl: "https://claude.ai/code/session_015Vm2MtBkbHdt6MRTLXRD9J",
  };
  const KEY = `${FIRE.ts}|${FIRE.node}|${FIRE.step}|${FIRE.task}`;

  it("answers a fire whose session opened a task on any node", () => {
    const taskOpens: TaskOpenLine[] = [
      {
        ts: "2026-12-01T18:56:55Z",
        task: "T436",
        node: "P2-N083", // another node: still counts (design 3)
        session: "session_015Vm2MtBkbHdt6MRTLXRD9J",
      },
    ];
    expect(answeredFires([FIRE], taskOpens)).toEqual(new Set([KEY]));
  });

  it("does not answer a fire whose session opened no task", () => {
    const taskOpens: TaskOpenLine[] = [
      {
        ts: "2026-12-01T18:56:55Z",
        task: "T436",
        node: "P2-N083",
        session: "session_someOtherSessionBody0",
      },
    ];
    expect(answeredFires([FIRE], taskOpens)).toEqual(new Set());
  });

  it("does not answer a fire with no fired-session line at all", () => {
    expect(answeredFires([], [])).toEqual(new Set());
  });
});

/**
 * Criterion 10 (P2-N122): measured over a frozen snapshot of
 * majodali/project-orchestrator's real `orchestration/journal.jsonl`,
 * at the commit named by the fixture file (T443's rework: the prior
 * measurement, in pull request #92's body, recorded only the
 * `answeredFires` aggregate — every session-body match regardless of
 * node — not the fires the rule actually changes the count of. F2
 * (docs/specs/p2-n113-fired-session-node.md) already found that a
 * match on the SAME node the fire names changes nothing: that node
 * either has an open task already (no candidate, no report reached)
 * or its close moves the `since` boundary past the fire, so it was
 * never counted either way. Only a match on a DIFFERENT node is the
 * rule's real effect, M7's category this test reproduces directly
 * against the fires named, rather than the spec's own count, since
 * the journal has grown since the spec was written and keeps growing
 * (RU-019: recorded whichever way it falls).
 */
describe("criterion 10: the rule's real effect over the real journal", () => {
  const FIXTURE_SHA = "e3484bdcd42c1d7a6b2004fb7cd6b5616461aa0c";
  const journalText = readFileSync(
    path.join(
      path.dirname(fileURLToPath(import.meta.url)),
      "fixtures",
      `journal.${FIXTURE_SHA.slice(0, 7)}.jsonl`,
    ),
    "utf8",
  );

  /** The five standing too-many-attempts reports the specification
   * names (M8): node and step, read from majodali/project-orchestrator's
   * orchestration/state.json decisions D235, D260, D288, D289, D295. */
  const STANDING_REPORTS: ReadonlyArray<{ node: string; step: string }> = [
    { node: "P2-N080", step: "specify" }, // D235
    { node: "P2-N071", step: "specify" }, // D260
    { node: "P2-N080", step: "execute" }, // D288
    { node: "P5-N003", step: "execute" }, // D289
    { node: "P2-N025", step: "execute" }, // D295
  ];

  it("names exactly the fired-session lines whose session claimed only a different node, and shows none is one of the five standing reports", () => {
    const { firedSession } = parseJournal(journalText);
    const taskOpens = parseTaskOpens(journalText);

    let sameNode = 0;
    let differentNodeOnly = 0;
    let none = 0;
    const effectLines: Array<{
      node: string;
      step: string;
      claimedOn: string[];
    }> = [];
    for (const fs of firedSession) {
      const body = sessionBody(fs.sessionId);
      const claims =
        body === null
          ? []
          : taskOpens.filter(
              (t) =>
                t.session !== null &&
                sessionBody(t.session) === body &&
                t.ts >= fs.ts,
            );
      if (claims.length === 0) {
        none++;
      } else if (claims.some((c) => c.node === fs.node)) {
        sameNode++;
      } else {
        differentNodeOnly++;
        effectLines.push({
          node: fs.node,
          step: fs.step,
          claimedOn: claims.map((c) => `${c.node} (${c.task})`),
        });
      }
    }

    // Method and number, recorded (RU-019): of 185 fired-session
    // lines at this commit, 141 match a task_open on the node fired
    // for (no behaviour change, F2), 8 match only a different node
    // (the rule's real effect — up from M7's 2, the journal having
    // grown since), and 36 match none.
    expect({
      sameNode,
      differentNodeOnly,
      none,
      total: firedSession.length,
    }).toEqual({ sameNode: 141, differentNodeOnly: 8, none: 36, total: 185 });
    expect(effectLines).toEqual([
      { node: "P2-N082", step: "execute", claimedOn: ["P2-N083 (T272)"] },
      { node: "P5-N001", step: "plan", claimedOn: ["P5-N003 (T318)"] },
      { node: "P5-N008", step: "execute", claimedOn: ["P5-N017 (T399)"] },
      { node: "P2-N122", step: "execute", claimedOn: ["P5-N023 (T421)"] },
      { node: "P2-N122", step: "execute", claimedOn: ["P5-N010 (T429)"] },
      { node: "P5-N030", step: "execute", claimedOn: ["P5-N020 (T442)"] },
      { node: "P2-N122", step: "execute", claimedOn: ["P5-N030 (T445)"] },
      { node: "P2-N129", step: "execute", claimedOn: ["P2-N122 (T450)"] },
    ]);

    // Conclusion (RU-019): none of the eight shares a node and step
    // with any of the five standing reports, so the rule would have
    // prevented none of them — the fires behind each report are
    // untouched by this change.
    for (const report of STANDING_REPORTS) {
      expect(
        effectLines.some(
          (l) => l.node === report.node && l.step === report.step,
        ),
      ).toBe(false);
    }
  });
});
