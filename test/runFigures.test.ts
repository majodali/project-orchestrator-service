import { describe, expect, it } from "vitest";

import { buildRunFigures, reduceRunFigures } from "../src/model/runFigures.js";
import { DEFAULT_MEASURE_SETTINGS } from "../src/model/measureSettings.js";
import { nodeAndDescendants } from "../src/model/run.js";
import type { State } from "../src/model/schema.js";
import { node, task } from "./support/states.js";

/**
 * A run's figures (P6-N011, child A): every figure traced to its
 * source, read from the lines and tasks of one run's window.
 */

const WINDOW_START = "2026-11-01T00:00:00Z";
const WINDOW_END = "2026-11-02T00:00:00Z";

function baseState(): State {
  return {
    schema: 0,
    project: "majodali/project-orchestrator-service",
    nodes: [
      node({
        id: "P1-N001",
        title: "The node under budget",
        stage: "executing",
        hold: { kind: "gated", reason: "owner review" },
        budget: { pullRequests: null, until: "2026-12-31" },
      }),
      node({
        id: "P1-N002",
        title: "Verification of the node under budget",
        kind: "check",
        parent: "P1-N001",
        stage: "specified",
      }),
    ],
    tasks: [
      task({
        id: "T001",
        node: "P1-N001",
        step: "execute",
        status: "closed",
        role: "implementer",
        model: "m1",
        session: "session_zzzzzzzzzzzzzzzz",
        tokens: { in: 100, out: 50 },
        costSource: "transcript",
        opened: "2026-11-01T01:00:00Z",
        closed: "2026-11-01T02:00:00Z",
        pr: "o/r#1",
      }),
      task({
        id: "T002",
        node: "P1-N002",
        step: "verify",
        status: "blocked",
        role: "reviewer",
        model: "mr",
        opened: "2026-11-01T03:00:00Z",
        closed: "2026-11-01T04:00:00Z",
        pr: null,
      }),
      task({
        id: "T003",
        node: "P1-N001",
        step: "execute",
        status: "closed",
        role: "implementer",
        model: null,
        opened: "2026-11-01T05:00:00Z",
        closed: "2026-11-01T05:30:00Z",
        pr: "o/r#1",
      }),
      task({
        id: "T004",
        node: "P1-N002",
        step: "verify",
        status: "closed",
        role: "reviewer",
        model: "mr",
        opened: "2026-11-01T06:00:00Z",
        closed: "2026-11-01T07:00:00Z",
        pr: null,
        findings: [
          { kind: "defect", text: "A defect." },
          { kind: "process", text: "A process finding." },
        ],
      }),
      task({
        id: "T005",
        node: "P1-N001",
        step: "execute",
        status: "closed",
        role: "implementer",
        model: "m2",
        session: "session_a1111111111111111",
        tokens: { in: 10, out: 20, cacheRead: 5, cacheWrite: 1 },
        costSource: "reported",
        opened: "2026-11-01T08:00:00Z",
        closed: "2026-11-01T08:30:00Z",
        pr: "o/r#2",
      }),
    ],
    decisions: [],
  };
}

function figuresFor(state: State) {
  const scope = nodeAndDescendants(state, "P1-N001");
  const tasksUnder = state.tasks.filter((t) => scope.has(t.node));
  const pullRequests = [
    ...new Set(tasksUnder.filter((t) => t.pr !== null).map((t) => t.pr!)),
  ];
  return buildRunFigures({
    state,
    nodeId: "P1-N001",
    number: 1,
    scope,
    tasksUnder,
    pullRequests,
    windowStart: WINDOW_START,
    windowEnd: WINDOW_END,
    settings: {
      ...DEFAULT_MEASURE_SETTINGS,
      focus: { ...DEFAULT_MEASURE_SETTINGS.focus, perDayCap: 1 },
    },
    stateWritten: [
      {
        ts: "2026-11-01T01:30:00Z",
        node: null,
        session: "the owner, in the view",
        kind: "decision-close",
      },
      {
        ts: "2026-11-01T01:31:00Z",
        node: null,
        session: "the owner, in the view",
        kind: null,
      },
      {
        ts: "2026-11-01T01:32:00Z",
        node: "P1-N001",
        session: "someone else",
        kind: "lift-hold",
      },
    ],
    viewFocus: [
      {
        ts: "2026-11-01T01:00:00Z",
        project: "majodali/project-orchestrator-service",
        seconds: 100,
      },
      {
        ts: "2026-11-01T01:10:00Z",
        project: "majodali/project-orchestrator-service",
        seconds: 200,
      },
    ],
    runAttention: [
      { ts: "2026-11-01T02:00:00Z", node: "P1-N001", number: 1, minutes: 10 },
      { ts: "2026-11-01T03:00:00Z", node: "P1-N001", number: 1, minutes: 20 },
      { ts: "2026-11-01T03:30:00Z", node: "P9-N999", number: 1, minutes: 999 },
    ],
    prReverted: [{ ts: "2026-11-01T09:00:00Z", node: "P1-N001", pr: "o/r#2" }],
    mergeWatchOpens: [
      {
        ts: "2026-11-01T02:30:00Z",
        repository: "o/r",
        sha: "abc1234",
        pr: "o/r#1",
        node: "P1-N001",
        task: null,
        session: null,
      },
    ],
    fired: [
      {
        ts: "2026-11-01T09:00:00Z",
        node: "P1-N001",
        step: "execute",
        task: "trig_1",
        session: null,
      },
      {
        ts: "2026-11-01T09:05:00Z",
        node: "P1-N001",
        step: "execute",
        task: "trig_2",
        session: null,
      },
    ],
    firedSession: [
      {
        ts: "2026-11-01T09:00:00Z",
        node: "P1-N001",
        step: "execute",
        task: "trig_1",
        sessionId: "session_a1111111111111111",
        sessionUrl: "https://claude.ai/code/session_a1111111111111111",
      },
      {
        ts: "2026-11-01T09:10:00Z",
        node: "P1-N001",
        step: "execute",
        task: "trig_3",
        sessionId: "session_b2222222222222222",
        sessionUrl: "https://claude.ai/code/session_b2222222222222222",
      },
      {
        ts: "2026-11-01T09:15:00Z",
        node: "P1-N001",
        step: "execute",
        task: "trig_4",
        sessionId: "not-alnum!!",
        sessionUrl: "https://claude.ai/code/not-alnum",
      },
    ],
  });
}

describe("buildRunFigures", () => {
  const figures = figuresFor(baseState());

  it("answers the owner's actions by kind, naming a missing kind other, labelled an estimate", () => {
    expect(figures.attention.actions).toEqual({
      total: 2,
      byKind: { "decision-close": 1, other: 1 },
      label: "estimate",
    });
  });

  it("answers the focused seconds, the post count and whether the cap was reached", () => {
    expect(figures.attention.focus).toEqual({
      seconds: 300,
      posts: 2,
      capped: true,
      label: "estimate",
    });
  });

  it("answers null with a reason when a run has no line of that kind", () => {
    const empty = buildRunFigures({
      state: baseState(),
      nodeId: "P1-N001",
      number: 1,
      scope: new Set(["P1-N001", "P1-N002"]),
      tasksUnder: [],
      pullRequests: [],
      windowStart: WINDOW_START,
      windowEnd: WINDOW_END,
      settings: DEFAULT_MEASURE_SETTINGS,
      stateWritten: [],
      viewFocus: [],
      runAttention: [],
      prReverted: [],
      mergeWatchOpens: [],
      fired: [],
      firedSession: [],
    });
    expect(empty.attention.actions.total).toBeNull();
    expect(empty.attention.actions).toHaveProperty("reason");
    expect(empty.attention.focus.seconds).toBeNull();
    expect(empty.attention.focus).toHaveProperty("reason");
    expect(empty.attention.minutes).toBeNull();
  });

  it("answers the owner's minutes, the last line for the run winning, never zero", () => {
    expect(figures.attention.minutes).toBe(20);
  });

  it("answers the four pull-request figures, each naming its source", () => {
    expect(figures.pullRequests.opened).toBe(2);
    expect(figures.pullRequests.merged.count).toBe(1);
    expect(figures.pullRequests.merged.source).toContain("merge-watch");
    expect(figures.pullRequests.held.count).toBe(2);
    expect(figures.pullRequests.held.source).toContain("point-in-time");
    expect(figures.pullRequests.reverted.count).toBe(1);
    expect(figures.pullRequests.reverted.source).toContain("owner's mark");
  });

  it("answers the review rounds and the rework, in all and per node", () => {
    expect(figures.review.rounds).toEqual({
      total: 2,
      byNode: { "P1-N001": 2 },
    });
    // T003 follows T002's blocked close; T005 follows T004's passing
    // close, so it is not rework, even though an earlier round failed.
    expect(figures.review.rework).toEqual({
      total: 1,
      byNode: { "P1-N001": 1 },
    });
  });

  it("sums findings by kind, counting a verify with none as none", () => {
    expect(figures.findings).toEqual({
      total: 2,
      byKind: { defect: 1, process: 1 },
    });
  });

  it("answers usage by pull request and by role, naming tasks with no measured cost", () => {
    const o1 = figures.usage.byPullRequest.find((r) => r.pr === "o/r#1")!;
    expect(o1.tokens).toEqual({
      in: 100,
      out: 50,
      cacheRead: 0,
      cacheWrite: 0,
    });
    expect(o1.models).toEqual(["m1"]);
    expect(o1.noCostTasks).toEqual(["T003"]);

    const implementer = figures.usage.byRole.find(
      (r) => r.role === "implementer",
    )!;
    expect(implementer.tokens).toEqual({
      in: 110,
      out: 70,
      cacheRead: 5,
      cacheWrite: 1,
    });
    expect(implementer.models.sort()).toEqual(["m1", "m2"]);
    expect(implementer.noCostTasks).toEqual(["T003"]);
  });

  it("counts the sessions that opened no task, by number, with the unparsable and no-fired-session counts apart", () => {
    expect(figures.usage.sessionsThatOpenedNoTask).toEqual({
      count: 1,
      unparsable: 1,
      fireWithNoSession: 1,
    });
  });

  it("answers, for each role, the models its tasks ran on with a count, and the number whose model is null", () => {
    const implementer = figures.modelsByRole.find(
      (r) => r.role === "implementer",
    )!;
    expect(implementer.models).toEqual({ m1: 1, m2: 1 });
    expect(implementer.nullModel).toBe(1);
  });

  it("names the finding kinds the settings section read", () => {
    expect(figures.measure.findingKinds).toEqual(
      DEFAULT_MEASURE_SETTINGS.findingKinds,
    );
  });
});

describe("reduceRunFigures", () => {
  it("leaves the figures untouched when they are inside the budget", () => {
    const figures = figuresFor(baseState());
    expect(reduceRunFigures(figures)).toEqual(figures);
  });

  it("reduces in the fixed order, naming what was cut, once a real answer exceeds the budget", () => {
    const state = baseState();
    // Many pull requests, each a no-cost task: forces every stage.
    for (let i = 0; i < 400; i += 1) {
      state.tasks.push(
        task({
          id: `T${100 + i}`,
          node: "P1-N001",
          step: "execute",
          status: "closed",
          role: "implementer",
          pr: `o/r#${i + 10}`,
          opened: "2026-11-01T10:00:00Z",
          closed: "2026-11-01T10:05:00Z",
        }),
      );
    }
    const figures = figuresFor(state);
    const bytesBefore = JSON.stringify(figures).length;
    const reduced = reduceRunFigures(figures, 4000);
    expect(bytesBefore).toBeGreaterThan(4000);
    expect(reduced.shortened).toBeDefined();
    expect(reduced.shortened!.length).toBeGreaterThan(0);
    expect(reduced.usage.byPullRequest).toEqual([]);
    for (const row of reduced.usage.byRole) {
      expect(row.noCostTasks).toEqual([]);
    }
  });
});
