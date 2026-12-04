import { describe, expect, it } from "vitest";

import { answerBytes } from "../src/model/answerBudgets.js";
import { reduceRunMeasures } from "../src/model/runFiguresBudget.js";
import type { RunMeasures } from "../src/model/runMeasures.js";

/**
 * The figures block of a `run_read` answer, reduced over its own
 * budget (P6-N011, child A, criterion 10, F7): the fixed order —
 * the named tasks with no measured cost, then the per-node rework
 * rows, then the per-pull-request rows — mirroring
 * test/claimEnvelope.test.ts's own direct-function approach, at byte
 * thresholds an HTTP app cannot pin exactly.
 */

function baseMeasures(): RunMeasures {
  return {
    ownerActions: { value: null, reason: "no owner action is recorded" },
    focus: { value: null, reason: "no view-focus line is recorded" },
    attentionMinutes: null,
    pullRequests: {
      opened: { count: 0, source: "the run's tasks" },
      merged: { count: 0, source: "the merge-watch lines" },
      held: { count: 0, source: "point-in-time" },
      reverted: { count: 0, source: "the owner's mark" },
    },
    reviewRounds: { inAll: 0, perNode: {} },
    rework: { inAll: 0, perNode: {} },
    findingsByKind: {},
    findingKinds: [
      "criterion-unmet",
      "defect",
      "test-gap",
      "process",
      "documentation",
      "cost",
    ],
    usage: {
      byPullRequest: {},
      byRole: {},
      noCostTasks: [],
      noCostTaskCount: 0,
      totalOmitsNoCostTasks: true,
      sessionsWithNoTask: 0,
      firesWithNoSession: 0,
      unparsableSessionBodies: 0,
    },
    modelsPerRole: {},
  };
}

function withNoCostTasks(count: number): RunMeasures {
  const measures = baseMeasures();
  const ids = Array.from({ length: count }, (_, i) => `T${1000 + i}`);
  return {
    ...measures,
    usage: {
      ...measures.usage,
      noCostTasks: ids,
      noCostTaskCount: ids.length,
    },
  };
}

function withReworkPerNode(count: number): RunMeasures {
  const measures = baseMeasures();
  const perNode: Record<string, number> = {};
  for (let i = 0; i < count; i += 1) perNode[`P9-N${1000 + i}`] = i + 1;
  return {
    ...measures,
    rework: { inAll: count, perNode },
  };
}

function withPullRequestRows(count: number): RunMeasures {
  const measures = baseMeasures();
  const byPullRequest: RunMeasures["usage"]["byPullRequest"] = {};
  for (let i = 0; i < count; i += 1) {
    byPullRequest[`majodali/project-orchestrator-service#${1000 + i}`] = {
      tokens: { in: 100, out: 200, cacheRead: 300, cacheWrite: 400 },
      models: ["claude-sonnet-5"],
      noCostCount: 0,
    };
  }
  return {
    ...measures,
    usage: { ...measures.usage, byPullRequest },
  };
}

describe("reduceRunMeasures (P6-N011, criterion 10)", () => {
  it("changes nothing under budget: no shortened field", () => {
    const measures = baseMeasures();
    const reduced = reduceRunMeasures(measures, 16 * 1024);
    expect(reduced.shortened).toBeUndefined();
    expect(reduced).toMatchObject(measures);
  });

  it("drops the named no-cost tasks first, kept as a count only", () => {
    const measures = withNoCostTasks(2000);
    const full = answerBytes(measures);
    const reduced = reduceRunMeasures(measures, full - 100);
    expect(reduced.usage.noCostTasks).toEqual([]);
    expect(reduced.usage.noCostTaskCount).toBe(2000);
    expect(reduced.shortened).toBeDefined();
    expect(reduced.shortened![0]).toContain("no measured cost");
  });

  it("drops the per-node rework rows second, kept as the total only", () => {
    const measures = withReworkPerNode(2000);
    const full = answerBytes(measures);
    const reduced = reduceRunMeasures(measures, full - 100);
    expect(reduced.rework.perNode).toEqual({});
    expect(reduced.rework.inAll).toBe(2000);
    expect(reduced.shortened).toBeDefined();
    expect(reduced.shortened!.some((s) => s.includes("rework"))).toBe(true);
  });

  it("drops the per-pull-request usage rows third", () => {
    const measures = withPullRequestRows(2000);
    const full = answerBytes(measures);
    const reduced = reduceRunMeasures(measures, full - 100);
    expect(reduced.usage.byPullRequest).toEqual({});
    expect(reduced.shortened).toBeDefined();
    expect(reduced.shortened!.some((s) => s.includes("per-pull-request"))).toBe(
      true,
    );
  });

  it("applies every stage, in order, when all three are oversized, and still reports the remainder if any", () => {
    const measures: RunMeasures = {
      ...baseMeasures(),
      usage: {
        ...withNoCostTasks(500).usage,
        byPullRequest: withPullRequestRows(500).usage.byPullRequest,
      },
      rework: withReworkPerNode(500).rework,
    };
    const reduced = reduceRunMeasures(measures, 1024);
    expect(reduced.usage.noCostTasks).toEqual([]);
    expect(reduced.rework.perNode).toEqual({});
    expect(reduced.usage.byPullRequest).toEqual({});
    expect(reduced.shortened).toBeDefined();
    expect(reduced.shortened!.length).toBeGreaterThanOrEqual(3);
  });
});
