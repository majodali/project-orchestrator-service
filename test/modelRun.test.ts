import { describe, expect, it } from "vitest";

import {
  budgetStatus,
  distinctPullRequestsSince,
  nodeAndDescendants,
  untilPassed,
} from "../src/model/run.js";
import {
  activeRun,
  nextRunNumber,
  parseRunJournal,
  prRevertedLine,
  runAlreadyEnded,
  runAttentionLine,
  runWakesPostedToday,
  viewFocusLine,
  type RunEndedLine,
  type RunStartedLine,
  type RunWakeUnansweredLine,
} from "../src/model/runLedger.js";
import type { State } from "../src/model/schema.js";
import { node, task } from "./support/states.js";

function stateWith(nodes: State["nodes"], tasks: State["tasks"] = []): State {
  return {
    schema: 0,
    project: "majodali/project-orchestrator-service",
    nodes,
    tasks,
    decisions: [],
  };
}

describe("nodeAndDescendants", () => {
  it("answers the node and every node beneath it", () => {
    const state = stateWith([
      node({ id: "P1-N001", title: "Root of the run", stage: "broken-down" }),
      node({
        id: "P1-N002",
        title: "Child of the run",
        stage: "executing",
        parent: "P1-N001",
      }),
      node({
        id: "P1-N003",
        title: "Grandchild of the run",
        stage: "executing",
        parent: "P1-N002",
      }),
      node({
        id: "P1-N004",
        title: "Unrelated other node",
        stage: "executing",
      }),
    ]);
    expect(nodeAndDescendants(state, "P1-N001")).toEqual(
      new Set(["P1-N001", "P1-N002", "P1-N003"]),
    );
  });
});

describe("distinctPullRequestsSince", () => {
  it("counts only distinct, non-null pull requests opened at or after the cutoff", () => {
    const state = stateWith(
      [node({ id: "P1-N001", title: "Node under budget", stage: "executing" })],
      [
        task({
          id: "T001",
          node: "P1-N001",
          opened: "2026-11-01T00:00:00Z",
          pr: "o/r#1",
        }),
        task({
          id: "T002",
          node: "P1-N001",
          opened: "2026-11-02T00:00:00Z",
          pr: "o/r#1",
        }),
        task({
          id: "T003",
          node: "P1-N001",
          opened: "2026-11-03T00:00:00Z",
          pr: "o/r#2",
        }),
        task({
          // Before the run started: not counted.
          id: "T004",
          node: "P1-N001",
          opened: "2026-10-31T23:59:59Z",
          pr: "o/r#3",
        }),
        task({
          // No pull request: not counted.
          id: "T005",
          node: "P1-N001",
          opened: "2026-11-04T00:00:00Z",
          pr: null,
        }),
      ],
    );
    expect(
      distinctPullRequestsSince(
        state,
        new Set(["P1-N001"]),
        "2026-11-01T00:00:00Z",
      ),
    ).toBe(2);
  });
});

describe("untilPassed", () => {
  it("is false for any moment within the date, UTC", () => {
    expect(untilPassed("2026-12-31", new Date("2026-12-31T23:59:59Z"))).toBe(
      false,
    );
  });
  it("is true from the first instant after the date ends, UTC", () => {
    expect(untilPassed("2026-12-31", new Date("2027-01-01T00:00:00Z"))).toBe(
      true,
    );
  });
});

describe("budgetStatus", () => {
  it("is not reached below the pull-request count and before the date", () => {
    const n = node({
      id: "P1-N001",
      title: "Node under budget",
      stage: "executing",
      budget: { pullRequests: 4, until: "2026-12-31" },
    });
    const state = stateWith(
      [n],
      [
        task({
          id: "T001",
          node: "P1-N001",
          opened: "2026-11-02T00:00:00Z",
          pr: "o/r#1",
        }),
      ],
    );
    const status = budgetStatus(
      state,
      n,
      "2026-11-01T00:00:00Z",
      new Date("2026-12-01T00:00:00Z"),
    );
    expect(status.reached).toBe(false);
    expect(status.figures).toEqual({ pullRequests: 1, untilPassed: false });
  });

  it("is reached once the pull-request count is met", () => {
    const n = node({
      id: "P1-N001",
      title: "Node under budget",
      stage: "executing",
      budget: { pullRequests: 2, until: null },
    });
    const state = stateWith(
      [n],
      [
        task({
          id: "T001",
          node: "P1-N001",
          opened: "2026-11-02T00:00:00Z",
          pr: "o/r#1",
        }),
        task({
          id: "T002",
          node: "P1-N001",
          opened: "2026-11-03T00:00:00Z",
          pr: "o/r#2",
        }),
      ],
    );
    const status = budgetStatus(
      state,
      n,
      "2026-11-01T00:00:00Z",
      new Date("2026-11-04T00:00:00Z"),
    );
    expect(status.reached).toBe(true);
    expect(status.figures.pullRequests).toBe(2);
  });

  it("is reached once the date has passed, even with no pull requests", () => {
    const n = node({
      id: "P1-N001",
      title: "Node under budget",
      stage: "executing",
      budget: { pullRequests: null, until: "2026-11-01" },
    });
    const state = stateWith([n]);
    const status = budgetStatus(
      state,
      n,
      "2026-10-01T00:00:00Z",
      new Date("2026-11-02T00:00:00Z"),
    );
    expect(status.reached).toBe(true);
    expect(status.figures.untilPassed).toBe(true);
  });
});

describe("parseRunJournal", () => {
  it("parses run-started, run-ended and run-wake-unanswered lines, skipping malformed ones", () => {
    const lines = [
      JSON.stringify({
        ts: "2026-11-01T00:00:00Z",
        event: "run-started",
        node: "P1-N001",
        number: 1,
        budget: { pullRequests: 4, until: null },
      }),
      JSON.stringify({
        ts: "2026-11-05T00:00:00Z",
        event: "run-ended",
        node: "P1-N001",
        number: 1,
        startedAt: "2026-11-01T00:00:00Z",
        reason: "budget",
        figures: { pullRequests: 4, untilPassed: false },
        mailbox: "majodali/project-orchestrator#99",
      }),
      JSON.stringify({
        ts: "2026-11-05T00:00:01Z",
        event: "run-wake-unanswered",
        node: "P1-N001",
        number: 1,
        reason: "cap",
      }),
      "not json at all",
      JSON.stringify({ event: "state-written", ts: "x" }),
    ].join("\n");
    const parsed = parseRunJournal(lines);
    expect(parsed.runStarted).toHaveLength(1);
    expect(parsed.runEnded).toHaveLength(1);
    expect(parsed.runWakeUnanswered).toHaveLength(1);
    expect(parsed.runEnded[0]!.mailbox).toBe(
      "majodali/project-orchestrator#99",
    );
  });
});

describe("nextRunNumber and activeRun", () => {
  const started: RunStartedLine[] = [
    {
      ts: "2026-11-01T00:00:00Z",
      node: "P1-N001",
      number: 1,
      budget: { pullRequests: 1, until: null },
    },
    {
      ts: "2026-11-10T00:00:00Z",
      node: "P1-N001",
      number: 2,
      budget: { pullRequests: 1, until: null },
    },
  ];
  const ended: RunEndedLine[] = [
    {
      ts: "2026-11-05T00:00:00Z",
      node: "P1-N001",
      number: 1,
      startedAt: "2026-11-01T00:00:00Z",
      reason: "budget",
      figures: { pullRequests: 1, untilPassed: false },
      mailbox: null,
    },
  ];

  it("counts the next number as one past every run-started line for the node", () => {
    expect(nextRunNumber(started, "P1-N001")).toBe(3);
    expect(nextRunNumber(started, "P2-N001")).toBe(1);
  });

  it("answers the latest run that has not ended, and undefined once it has", () => {
    expect(activeRun(started, ended, "P1-N001")).toEqual(started[1]);
    expect(activeRun(started.slice(0, 1), ended, "P1-N001")).toBeUndefined();
  });

  it("runAlreadyEnded matches by node and number", () => {
    expect(runAlreadyEnded(ended, "P1-N001", 1)).toBe(true);
    expect(runAlreadyEnded(ended, "P1-N001", 2)).toBe(false);
  });
});

describe("the three lines the view writes (P6-N011)", () => {
  it("parses view-focus, run-attention and pr-reverted lines, skipping malformed ones", () => {
    const lines = [
      viewFocusLine({
        ts: "2026-11-01T00:00:00Z",
        project: "majodali/project-orchestrator-service",
        seconds: 42,
      }),
      runAttentionLine({
        ts: "2026-11-01T00:01:00Z",
        node: "P1-N001",
        number: 1,
        minutes: 30,
      }),
      prRevertedLine({
        ts: "2026-11-01T00:02:00Z",
        node: "P1-N001",
        pr: "majodali/project-orchestrator-service#1",
      }),
      JSON.stringify({ event: "view-focus", ts: "x" }), // missing fields
      "not json",
    ].join("\n");
    const parsed = parseRunJournal(lines);
    expect(parsed.viewFocus).toEqual([
      {
        ts: "2026-11-01T00:00:00Z",
        project: "majodali/project-orchestrator-service",
        seconds: 42,
      },
    ]);
    expect(parsed.runAttention).toEqual([
      { ts: "2026-11-01T00:01:00Z", node: "P1-N001", number: 1, minutes: 30 },
    ]);
    expect(parsed.prReverted).toEqual([
      {
        ts: "2026-11-01T00:02:00Z",
        node: "P1-N001",
        pr: "majodali/project-orchestrator-service#1",
      },
    ]);
  });

  it("each line builder names its own event", () => {
    expect(
      JSON.parse(viewFocusLine({ ts: "t", project: "o/r", seconds: 1 })).event,
    ).toBe("view-focus");
    expect(
      JSON.parse(
        runAttentionLine({ ts: "t", node: "P1-N001", number: 1, minutes: 1 }),
      ).event,
    ).toBe("run-attention");
    expect(
      JSON.parse(prRevertedLine({ ts: "t", node: "P1-N001", pr: "o/r#1" }))
        .event,
    ).toBe("pr-reverted");
  });
});

describe("runWakesPostedToday", () => {
  it("counts a run-ended line with a mailbox and no matching unanswered line, within the UTC day", () => {
    const now = new Date("2026-11-05T18:00:00Z");
    const ended: RunEndedLine[] = [
      {
        ts: "2026-11-05T01:00:00Z",
        node: "P1-N001",
        number: 1,
        startedAt: null,
        reason: "budget",
        figures: { pullRequests: 1, untilPassed: false },
        mailbox: "o/r#1",
      },
      {
        // Answered: not counted.
        ts: "2026-11-05T02:00:00Z",
        node: "P1-N002",
        number: 1,
        startedAt: null,
        reason: "budget",
        figures: { pullRequests: 1, untilPassed: false },
        mailbox: "o/r#1",
      },
      {
        // Yesterday: not counted.
        ts: "2026-11-04T02:00:00Z",
        node: "P1-N003",
        number: 1,
        startedAt: null,
        reason: "budget",
        figures: { pullRequests: 1, untilPassed: false },
        mailbox: "o/r#1",
      },
    ];
    const unanswered: RunWakeUnansweredLine[] = [
      { ts: "2026-11-05T02:00:01Z", node: "P1-N002", number: 1, reason: "cap" },
    ];
    expect(runWakesPostedToday(ended, unanswered, now)).toBe(1);
  });
});
