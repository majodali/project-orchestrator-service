import { describe, expect, it } from "vitest";

import {
  attentionMinutes,
  findingsByKind,
  focusFigure,
  ownerActionsByKind,
  pullRequestFigures,
} from "../src/model/runMeasures.js";
import { node, task } from "./support/states.js";
import type { State } from "../src/model/schema.js";

/**
 * What a run measures, in the service (P6-N011, child A): the pure
 * figure-building functions `run_read` wires together, each tested on
 * its own — the integration through `run_read` itself is
 * test/stateTools.test.ts's "run_read: measures" block.
 */

const VIEW = "the owner, in the view";

describe("ownerActionsByKind (spec criterion 2)", () => {
  it("answers null and a reason for a run with no such line", () => {
    expect(
      ownerActionsByKind(
        "",
        VIEW,
        "2026-01-01T00:00:00Z",
        "2026-01-02T00:00:00Z",
      ),
    ).toEqual({
      value: null,
      reason: "no owner action is recorded for this run",
    });
  });

  it("counts the view's own state-written lines by kind, with a total, and buckets a missing kind as other", () => {
    const lines = [
      JSON.stringify({
        ts: "2026-01-01T01:00:00Z",
        event: "state-written",
        session: VIEW,
        kind: "decision-close",
      }),
      JSON.stringify({
        ts: "2026-01-01T02:00:00Z",
        event: "state-written",
        session: VIEW,
        kind: "approve-start",
      }),
      JSON.stringify({
        ts: "2026-01-01T03:00:00Z",
        event: "state-written",
        session: VIEW,
      }),
      // Outside bounds: not counted.
      JSON.stringify({
        ts: "2026-01-05T00:00:00Z",
        event: "state-written",
        session: VIEW,
        kind: "lift-hold",
      }),
      // Not the view's own session: not counted.
      JSON.stringify({
        ts: "2026-01-01T04:00:00Z",
        event: "state-written",
        session: "session_abc",
        kind: "lift-hold",
      }),
    ].join("\n");
    const result = ownerActionsByKind(
      lines,
      VIEW,
      "2026-01-01T00:00:00Z",
      "2026-01-02T00:00:00Z",
    );
    expect(result).toEqual({
      label: "estimate",
      byKind: { "decision-close": 1, "approve-start": 1, other: 1 },
      total: 3,
    });
  });
});

describe("focusFigure (plan: 'The time the view was in focus')", () => {
  const PROJECT = "majodali/project-orchestrator-service";

  it("answers null and a reason when no view-focus line is recorded", () => {
    expect(
      focusFigure(
        [],
        PROJECT,
        "2026-01-01T00:00:00Z",
        "2026-01-02T00:00:00Z",
        40,
      ),
    ).toEqual({
      value: null,
      reason: "no view-focus line is recorded for this run",
    });
  });

  it("sums the seconds inside bounds and reports whether the daily cap was reached", () => {
    const lines = [
      { ts: "2026-01-01T01:00:00Z", project: PROJECT, seconds: 600 },
      { ts: "2026-01-01T02:00:00Z", project: PROJECT, seconds: 300 },
      // A different project: not counted.
      { ts: "2026-01-01T03:00:00Z", project: "other/repo", seconds: 900 },
    ];
    const result = focusFigure(
      lines,
      PROJECT,
      "2026-01-01T00:00:00Z",
      "2026-01-02T00:00:00Z",
      40,
    );
    expect(result).toEqual({
      label: "estimate",
      seconds: 900,
      posts: 2,
      capReached: false,
    });
  });

  it("reports the cap reached once a day's accepted posts reach it", () => {
    const lines = Array.from({ length: 3 }, (_, i) => ({
      ts: `2026-01-01T0${i}:00:00Z`,
      project: PROJECT,
      seconds: 100,
    }));
    const result = focusFigure(
      lines,
      PROJECT,
      "2026-01-01T00:00:00Z",
      "2026-01-02T00:00:00Z",
      3,
    );
    expect(result).toMatchObject({ capReached: true });
  });
});

describe('attentionMinutes (plan: "The owner\'s own estimate in minutes")', () => {
  it("answers null when none was entered", () => {
    expect(attentionMinutes([], "P1-N001", 1)).toBeNull();
  });

  it("answers the last entry for the run, a second entry winning over the first", () => {
    const lines = [
      { ts: "2026-01-01T01:00:00Z", node: "P1-N001", number: 1, minutes: 30 },
      { ts: "2026-01-01T02:00:00Z", node: "P1-N001", number: 1, minutes: 45 },
      // A different run: not read.
      { ts: "2026-01-01T03:00:00Z", node: "P1-N001", number: 2, minutes: 99 },
    ];
    expect(attentionMinutes(lines, "P1-N001", 1)).toBe(45);
  });
});

describe("pullRequestFigures (spec criterion 5)", () => {
  function baseState(): State {
    return {
      schema: 0,
      project: "majodali/project-orchestrator",
      nodes: [
        node({ id: "P1-N001", title: "Root", stage: "broken-down" }),
        node({
          id: "P1-N002",
          title: "Done",
          stage: "done",
          parent: "P1-N001",
        }),
        node({
          id: "P1-N003",
          title: "Held",
          stage: "verifying",
          parent: "P1-N001",
          hold: { kind: "gated", reason: "owner review" },
        }),
      ],
      tasks: [],
      decisions: [],
    };
  }

  const PR1 = "majodali/project-orchestrator-service#1";
  const PR2 = "majodali/project-orchestrator-service#2";
  const PR3 = "majodali/project-orchestrator-service#3";

  it("counts opened, merged (from merge-watch lines), held (point-in-time) and reverted (the owner's mark), each once", () => {
    const state = baseState();
    const tasksUnder = [
      task({ id: "T001", node: "P1-N002", pr: PR1 }),
      task({ id: "T002", node: "P1-N003", pr: PR2 }),
      task({ id: "T003", node: "P1-N003", pr: PR3 }),
    ];
    const mergeWatchOpens = [
      {
        ts: "2026-01-01T01:00:00Z",
        repository: "majodali/project-orchestrator-service",
        sha: "a".repeat(40),
        pr: PR1,
        node: "P1-N002",
        task: "T001",
        session: null,
      },
    ];
    const prReverted = [{ pr: PR3 }, { pr: PR3 }];
    const figures = pullRequestFigures(
      state,
      tasksUnder,
      [PR1, PR2, PR3],
      mergeWatchOpens,
      prReverted,
      "2026-01-01T00:00:00Z",
      "2026-01-02T00:00:00Z",
    );
    expect(figures.opened).toEqual({ count: 3, source: "the run's tasks" });
    expect(figures.merged.count).toBe(1);
    // PR2's node (P1-N003) is not done and carries a hold: held.
    // PR3's node is the same node, also held.
    expect(figures.held.count).toBe(2);
    // A second mark of PR3 counts once.
    expect(figures.reverted.count).toBe(1);
  });
});

describe("findingsByKind (spec criterion 7)", () => {
  it("sums findings across the run's tasks, by kind", () => {
    const tasksUnder = [
      task({
        id: "T001",
        node: "P1-N001",
        step: "verify",
        findings: [
          { kind: "defect", text: "A bug." },
          { kind: "process", text: "A process gap." },
        ],
      }),
      task({
        id: "T002",
        node: "P1-N001",
        step: "verify",
        findings: [{ kind: "defect", text: "Another bug." }],
      }),
      task({ id: "T003", node: "P1-N001" }),
    ];
    expect(findingsByKind(tasksUnder)).toEqual({ defect: 2, process: 1 });
  });

  it("answers an empty object for a run with no findings", () => {
    expect(findingsByKind([task({ id: "T001", node: "P1-N001" })])).toEqual({});
  });
});
