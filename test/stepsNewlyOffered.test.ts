import { describe, expect, it } from "vitest";

import { stepsNewlyOffered } from "../src/model/loop.js";
import { node } from "./support/states.js";
import type { State } from "../src/model/schema.js";

/**
 * `stepsNewlyOffered` (P5-N101, child 4, refinement 1): the pure
 * diff `src/model/store.ts` runs around every commit to write
 * `step-offered` lines — tested here on its own; the journal lines
 * it produces end to end are test/loop.test.ts's own.
 */

function stateWith(nodes: State["nodes"]): State {
  return {
    schema: 0,
    project: "majodali/project-orchestrator-service",
    nodes,
    tasks: [],
    decisions: [],
  };
}

describe("stepsNewlyOffered", () => {
  it("answers nothing when nothing changed", () => {
    const state = stateWith([
      node({ id: "P1-N001", title: "A part", stage: "specified" }),
    ]);
    expect(stepsNewlyOffered(state, state)).toEqual([]);
  });

  it("answers a brand new node's offer, counting nothing before it existed", () => {
    const before = stateWith([]);
    const after = stateWith([
      node({ id: "P1-N001", title: "A part", stage: "identified" }),
    ]);
    expect(stepsNewlyOffered(before, after)).toEqual([
      { node: "P1-N001", step: "plan" },
    ]);
  });

  it("answers nothing for a node that already offered the step", () => {
    const before = stateWith([
      node({ id: "P1-N001", title: "A part", stage: "specified" }),
    ]);
    const after = stateWith([
      node({ id: "P1-N001", title: "A part (renamed)", stage: "specified" }),
    ]);
    expect(stepsNewlyOffered(before, after)).toEqual([]);
  });

  it("answers a node that newly offers once its hold is lifted", () => {
    const before = stateWith([
      node({
        id: "P1-N001",
        title: "A part",
        stage: "specified",
        hold: { kind: "blocked", reason: "x" },
      }),
    ]);
    const after = stateWith([
      node({ id: "P1-N001", title: "A part", stage: "specified", hold: null }),
    ]);
    expect(stepsNewlyOffered(before, after)).toEqual([
      { node: "P1-N001", step: "execute" },
      { node: "P1-N001", step: "break down" },
    ]);
  });

  it("answers a node that newly offers once its dependency is done", () => {
    const before = stateWith([
      node({
        id: "P1-N001",
        title: "A part",
        stage: "done",
        done: "2026-10-01",
      }),
      node({
        id: "P1-N002",
        title: "The part that waits",
        stage: "identified",
        after: ["P1-N001"],
        outcome: null,
      }),
    ]);
    // Already done at `before`, so no change there; this exercises a
    // dependency that becomes done in the same commit.
    const stillWaiting = stateWith([
      node({ id: "P1-N001", title: "A part", stage: "executing" }),
      node({
        id: "P1-N002",
        title: "The part that waits",
        stage: "identified",
        after: ["P1-N001"],
        outcome: null,
      }),
    ]);
    const nowDone = stateWith([
      node({
        id: "P1-N001",
        title: "A part",
        stage: "done",
        done: "2026-10-30",
      }),
      node({
        id: "P1-N002",
        title: "The part that waits",
        stage: "identified",
        after: ["P1-N001"],
        outcome: null,
      }),
    ]);
    expect(stepsNewlyOffered(before, before)).toEqual([]);
    expect(stepsNewlyOffered(stillWaiting, nowDone)).toEqual([
      { node: "P1-N002", step: "plan" },
    ]);
  });

  it("never offers a step for a node that no longer exists", () => {
    const before = stateWith([
      node({ id: "P1-N001", title: "A part", stage: "specified" }),
    ]);
    const after = stateWith([]);
    expect(stepsNewlyOffered(before, after)).toEqual([]);
  });
});
