import { describe, expect, it } from "vitest";

import {
  bareFires,
  costPerNodeDone,
  decisionWait,
  handActions,
  leadTime,
  offeredStepWait,
  projectMeasureWindows,
  reworkAndRefusals,
  type LeadTimeDetail,
} from "../src/model/projectMeasures.js";
import { decision, node, task } from "./support/states.js";
import type { Node, State } from "../src/model/schema.js";

/**
 * The project's seven value measures (P5-N101, child 4), each tested
 * on its own — the integration through `measures_read` is
 * test/measuresRead.test.ts.
 */

const FROM = "2026-10-23T12:00:00Z";
const UNTIL = "2026-10-30T12:00:00Z";

function baseState(): State {
  return {
    schema: 0,
    project: "majodali/project-orchestrator-service",
    nodes: [],
    tasks: [],
    decisions: [],
  };
}

describe("projectMeasureWindows", () => {
  it("answers five windows, the last 7 days nearest, each 7 days wide and contiguous", () => {
    const windows = projectMeasureWindows(new Date(UNTIL));
    expect(windows).toHaveLength(5);
    expect(windows[0]).toMatchObject({ from: FROM, until: UNTIL });
    for (let i = 0; i < windows.length; i += 1) {
      const w = windows[i]!;
      expect(Date.parse(w.until) - Date.parse(w.from)).toBe(7 * 86_400_000);
      if (i > 0) expect(w.until).toBe(windows[i - 1]!.from);
    }
  });
});

describe("decisionWait (criterion 11, refinement 2)", () => {
  it("answers null and a reason when no decision closed in the window", () => {
    expect(decisionWait([], FROM, UNTIL)).toMatchObject({
      value: null,
      unit: "hours",
      direction: "lower is better",
      reason: "no decision closed in this window",
    });
  });

  it("answers null and a reason when decisions closed but none carry opened", () => {
    const decisions = [
      decision({ id: "D001", question: "Q", decided: "2026-10-27" }),
    ];
    const figure = decisionWait(decisions, FROM, UNTIL);
    expect(figure.value).toBeNull();
    expect(figure.reason).toContain("none carrying an opened field");
  });

  it("reads the median and 90th-percentile wait in hours, split by who closed", () => {
    const decisions = [
      decision({
        id: "D001",
        question: "Q1",
        opened: "2026-10-27T00:00:00Z",
        decided: "2026-10-27",
        answeredBy: "view",
      }),
      decision({
        id: "D002",
        question: "Q2",
        opened: "2026-10-26T00:00:00Z",
        decided: "2026-10-28",
        answeredBy: "session_abc123def456",
      }),
      // Outside the window: not counted.
      decision({
        id: "D003",
        question: "Q3",
        opened: "2026-10-01T00:00:00Z",
        decided: "2026-10-02",
        answeredBy: "view",
      }),
    ];
    const figure = decisionWait(decisions, FROM, UNTIL);
    expect(figure.value).toBe(24);
    expect(figure.detail).toMatchObject({
      count: 2,
      byCloser: { view: 1, session: 1 },
      excludedForNoOpenedField: 0,
    });
  });
});

describe("offeredStepWait (criterion 11, refinements 1 and 2)", () => {
  it("answers null with a reason when nothing was offered in the window", () => {
    expect(offeredStepWait([], [], [], FROM, UNTIL)).toMatchObject({
      value: null,
      reason: "no step was newly offered in this window",
    });
  });

  it("answers null when offers in the window have no claim yet", () => {
    const figure = offeredStepWait(
      [{ ts: "2026-10-27T00:00:00Z", node: "P1-N001", step: "execute" }],
      [],
      [],
      FROM,
      UNTIL,
    );
    expect(figure.value).toBeNull();
    expect(figure.reason).toContain("none claimed yet");
  });

  it("reads the median wait from the offer to the task that claimed it", () => {
    const tasks = [
      task({
        id: "T001",
        node: "P1-N001",
        opened: "2026-10-27T05:00:00Z",
      }),
    ];
    const figure = offeredStepWait(
      [{ ts: "2026-10-27T00:00:00Z", node: "P1-N001", step: "execute" }],
      [],
      tasks,
      FROM,
      UNTIL,
    );
    expect(figure.value).toBe(5);
    expect(figure.detail).toEqual({ count: 1, unclaimed: 0 });
  });
});

describe("bareFires (criterion 11, refinement 3)", () => {
  it("answers null with a reason when no fire started a session in the window", () => {
    expect(bareFires([], [], FROM, UNTIL)).toMatchObject({
      value: null,
      reason: "no fire started a session in this window",
    });
  });

  it("counts fired sessions that opened no task as bare, and the share", () => {
    const firedSession = [
      {
        ts: "2026-10-27T00:00:00Z",
        node: "P1-N001",
        step: "execute",
        task: "trig_1",
        sessionId: "scheduled-implementer_abc123def456ghi7",
        sessionUrl: "https://example/1",
      },
      {
        ts: "2026-10-28T00:00:00Z",
        node: "P1-N002",
        step: "execute",
        task: "trig_2",
        sessionId: "scheduled-implementer_zzz999yyy888xxx7",
        sessionUrl: "https://example/2",
      },
    ];
    const taskOpens = [
      {
        ts: "2026-10-27T00:05:00Z",
        task: "T001",
        node: "P1-N001",
        session: "scheduled-implementer_abc123def456ghi7",
      },
    ];
    const figure = bareFires(firedSession, taskOpens, FROM, UNTIL);
    expect(figure.value).toBe(1);
    expect(figure.detail).toEqual({ total: 2, share: 0.5 });
  });
});

describe("reworkAndRefusals (criterion 11)", () => {
  it("answers zero when nothing happened in the window", () => {
    expect(reworkAndRefusals(baseState(), [], [], FROM, UNTIL)).toMatchObject({
      value: 0,
    });
  });

  it("counts an execute task opened after a blocked verify on the same node, project-wide", () => {
    const state: State = {
      ...baseState(),
      nodes: [
        node({ id: "P1-N001", title: "A part", stage: "executing" }),
        node({
          id: "P1-N002",
          title: "Verification of A part",
          kind: "check",
          stage: "specified",
          parent: "P1-N001",
        }),
      ],
      tasks: [
        task({
          id: "T001",
          node: "P1-N002",
          step: "verify",
          status: "blocked",
          closed: "2026-10-26T00:00:00Z",
        }),
        task({
          id: "T002",
          node: "P1-N001",
          step: "execute",
          status: "closed",
          opened: "2026-10-27T00:00:00Z",
        }),
      ],
    };
    const figure = reworkAndRefusals(state, [], [], FROM, UNTIL);
    expect(figure.value).toBe(1);
    expect(figure.detail).toMatchObject({
      reworkInAll: 1,
      reworkPerNode: { "P1-N001": 1 },
      refusedCloses: 0,
      refusedMerges: 0,
    });
  });

  it("adds close-refused and merge-refused lines in the window to the total", () => {
    const closeRefused = [
      {
        ts: "2026-10-27T00:00:00Z",
        task: "T001",
        node: "P1-N001",
        session: null,
        reason: "refused",
      },
    ];
    const mergeRefused = [
      {
        ts: "2026-10-28T00:00:00Z",
        event: "merge-refused" as const,
        node: "P1-N001",
        task: "T002",
        session: null,
        ref: "owner/repo#1",
        mergeable: false,
        mergeableState: "dirty",
        mergeCall: null,
        reason: "refused",
        rules: null,
      },
    ];
    const figure = reworkAndRefusals(
      baseState(),
      closeRefused,
      mergeRefused,
      FROM,
      UNTIL,
    );
    expect(figure.value).toBe(2);
    expect(figure.detail).toMatchObject({ refusedCloses: 1, refusedMerges: 1 });
  });
});

describe("costPerNodeDone (criterion 11)", () => {
  it("answers null with a reason when no node reached done in the window", () => {
    expect(costPerNodeDone(baseState(), FROM, UNTIL)).toMatchObject({
      value: null,
      reason: "no node reached done in this window",
    });
  });

  it("sums the tokens of a done node's tasks, by node and role, naming no-cost tasks", () => {
    const state: State = {
      ...baseState(),
      nodes: [
        node({
          id: "P1-N001",
          title: "A part",
          stage: "done",
          done: "2026-10-27",
        }),
      ],
      tasks: [
        task({
          id: "T001",
          node: "P1-N001",
          role: "implementer",
          tokens: { in: 100, out: 200 },
          costSource: "reported",
        }),
        task({
          id: "T002",
          node: "P1-N001",
          step: "verify",
          role: "reviewer",
          tokens: { in: 0, out: 0 },
        }),
      ],
    };
    const figure = costPerNodeDone(state, FROM, UNTIL);
    expect(figure.value).toBe(300);
    expect(figure.detail).toMatchObject({
      nodesDone: 1,
      totalIn: 100,
      totalOut: 200,
      noCostTasks: ["T002"],
      noCostTaskCount: 1,
    });
  });
});

describe("handActions (criterion 11, refinement 4)", () => {
  it("answers null with a reason when no owner action is recorded", () => {
    expect(
      handActions("", "the owner, in the view", FROM, UNTIL),
    ).toMatchObject({ value: null });
  });

  it("counts the view's own state-written lines by kind", () => {
    const view = "the owner, in the view";
    const lines = [
      JSON.stringify({
        ts: "2026-10-27T00:00:00Z",
        event: "state-written",
        session: view,
        kind: "lift-hold",
      }),
      JSON.stringify({
        ts: "2026-10-28T00:00:00Z",
        event: "state-written",
        session: view,
        kind: "decision-close",
      }),
    ];
    const figure = handActions(lines.join("\n"), view, FROM, UNTIL);
    expect(figure.value).toBe(2);
    expect(figure.detail).toEqual({
      byKind: { "lift-hold": 1, "decision-close": 1 },
    });
  });
});

describe("leadTime (criterion 11, D605)", () => {
  const MIN = 3;

  it("answers null with a reason when no node reached done in the window", () => {
    expect(leadTime(baseState(), FROM, UNTIL, MIN)).toMatchObject({
      value: null,
      unit: "days",
      reason: "no node reached done in this window",
    });
  });

  it("answers null with a reason when done nodes carry no added field", () => {
    const state: State = {
      ...baseState(),
      nodes: [
        node({
          id: "P1-N001",
          title: "A part",
          stage: "done",
          done: "2026-10-27",
        }),
      ],
    };
    const figure = leadTime(state, FROM, UNTIL, MIN);
    expect(figure.value).toBeNull();
    expect(figure.reason).toContain("none carrying an added field");
  });

  it("reads the median days from added to done", () => {
    const state: State = {
      ...baseState(),
      nodes: [
        node({
          id: "P1-N001",
          title: "A part",
          stage: "done",
          done: "2026-10-27",
          added: "2026-10-25T00:00:00Z",
        }),
      ],
    };
    const figure = leadTime(state, FROM, UNTIL, MIN);
    expect(figure.value).toBe(2);
    expect(figure.detail).toMatchObject({
      count: 1,
      excludedForNoAddedField: 0,
    });
  });
});

describe("leadTime's byComplexity and byValue (P5-N121, child 2, criteria 9, 11)", () => {
  const MIN = 2;

  function workNode(id: string, days: number, extra: Partial<Node> = {}): Node {
    return node({
      id,
      title: `Work ${id}`,
      stage: "done",
      done: "2026-10-27",
      added: `2026-10-${27 - days}T00:00:00Z`,
      ...extra,
    });
  }

  it("counts only work nodes, by level, with the unrated in their own cell", () => {
    const state: State = {
      ...baseState(),
      nodes: [
        workNode("P1-N001", 2, {
          complexity: { level: 3, basis: "estimate", at: FROM, by: "owner" },
        }),
        workNode("P1-N002", 4, {
          complexity: { level: 3, basis: "estimate", at: FROM, by: "owner" },
        }),
        workNode("P1-N003", 6),
        node({
          id: "P1-N900",
          kind: "check",
          title: "Verification of a part",
          stage: "done",
          done: "2026-10-27",
          added: "2026-10-26T00:00:00Z",
          complexity: { level: 5, basis: "estimate", at: FROM, by: "owner" },
        }),
      ],
    };
    const figure = leadTime(state, FROM, UNTIL, MIN);
    const detail = figure.detail as unknown as LeadTimeDetail;
    expect(detail.byComplexity["3"]).toMatchObject({ median: 3, count: 2 });
    expect(detail.byComplexity["1"]).toMatchObject({ count: 0, median: null });
    expect(detail.byComplexity.unrated).toMatchObject({
      median: null,
      count: 1,
    });
    expect(detail.byComplexity.unrated.reason).toContain(
      "improve.minimumPerCell (2)",
    );
    expect(detail.excludedCheckNodes).toBe(1);
    // The headline value still counts the check node (D670's default):
    // days [2, 4, 6, 1] sorted [1, 2, 4, 6], median 3.
    expect(figure.value).toBe(3);
  });

  it("reads value through the inheritance walk, own before ancestor, unrated with neither", () => {
    const state: State = {
      ...baseState(),
      nodes: [
        node({
          id: "P1-N000",
          title: "Parent",
          stage: "done",
          value: { level: 4, basis: "estimate", at: FROM, by: "owner" },
        }),
        workNode("P1-N001", 2, { parent: "P1-N000" }),
        workNode("P1-N002", 2, { parent: "P1-N000" }),
        workNode("P1-N003", 10, {
          value: { level: 2, basis: "estimate", at: FROM, by: "owner" },
        }),
      ],
    };
    const figure = leadTime(state, FROM, UNTIL, MIN);
    const detail = figure.detail as unknown as LeadTimeDetail;
    expect(detail.byValue["4"]).toMatchObject({ median: 2, count: 2 });
    expect(detail.byValue["2"]).toMatchObject({ count: 1 });
    expect(detail.coverage.value).toMatchObject({
      own: 1,
      inherited: 2,
      none: 0,
    });
  });

  it("names the complexity basis and the value basis in coverage over done work nodes, regardless of added", () => {
    const state: State = {
      ...baseState(),
      nodes: [
        node({
          id: "P1-N001",
          title: "Rated by estimate",
          stage: "done",
          done: "2026-10-27",
          complexity: { level: 2, basis: "estimate", at: FROM, by: "owner" },
        }),
        node({
          id: "P1-N002",
          title: "Rated by model",
          stage: "done",
          done: "2026-10-27",
          complexity: { level: 2, basis: "model", at: FROM, by: "owner" },
        }),
        node({
          id: "P1-N003",
          title: "Unrated",
          stage: "done",
          done: "2026-10-27",
          added: "2026-10-25T00:00:00Z",
        }),
      ],
    };
    const figure = leadTime(state, FROM, UNTIL, MIN);
    const detail = figure.detail as unknown as LeadTimeDetail;
    expect(detail.coverage.complexity).toMatchObject({
      estimate: 1,
      model: 1,
      none: 1,
    });
    expect(detail.minimumPerCell).toBe(MIN);
  });
});
