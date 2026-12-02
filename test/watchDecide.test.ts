import { describe, expect, it } from "vitest";

import {
  diffForWatches,
  pullRequestWatchesToFire,
  quietWatchesToFire,
  watchesToFire,
} from "../src/watch/decide.js";
import type { LiveWatch } from "../src/watch/ledger.js";
import type { State } from "../src/model/schema.js";
import { decision, node, task } from "./support/states.js";

/** The watch decision (P5-N033, "The five conditions"; specification
 * criterion 4): one true and one false case for each condition. */

function stateWith(partial: Partial<State>): State {
  return {
    schema: 0,
    project: "majodali/project-orchestrator",
    nodes: [],
    tasks: [],
    decisions: [],
    ...partial,
  };
}

function watch(over: Partial<LiveWatch> = {}): LiveWatch {
  return {
    id: "WA-001",
    node: "P5-N001",
    condition: { type: "stage", stages: ["done"] },
    session: "session_abc",
    sessionBody: "abc",
    mailbox: "majodali/project-orchestrator#149",
    reason: "notify",
    setAt: "2026-12-01T00:00:00Z",
    expiresAt: "2026-12-02T00:00:00Z",
    repeating: false,
    ...over,
  };
}

describe("diffForWatches: stage", () => {
  it("names a node that reached a new stage (true)", () => {
    const before = stateWith({
      nodes: [node({ id: "P5-N001", title: "x", stage: "executing" })],
    });
    const after = stateWith({
      nodes: [node({ id: "P5-N001", title: "x", stage: "verifying" })],
    });
    expect(diffForWatches(before, after).stageChanges).toEqual([
      { node: "P5-N001", from: "executing", to: "verifying" },
    ]);
  });

  it("names nothing when no node's stage changed (false)", () => {
    const before = stateWith({
      nodes: [node({ id: "P5-N001", title: "x", stage: "executing" })],
    });
    const after = stateWith({
      nodes: [
        node({ id: "P5-N001", title: "x", stage: "executing", note: "x" }),
      ],
    });
    expect(diffForWatches(before, after).stageChanges).toEqual([]);
  });
});

describe("diffForWatches: task", () => {
  it("names an opened task (true)", () => {
    const before = stateWith({ tasks: [] });
    const after = stateWith({
      tasks: [task({ id: "T001", node: "P5-N001", status: "open" })],
    });
    expect(diffForWatches(before, after).taskOpens).toEqual([
      { node: "P5-N001" },
    ]);
  });

  it("names a closed task with its status (true)", () => {
    const before = stateWith({
      tasks: [task({ id: "T001", node: "P5-N001", status: "open" })],
    });
    const after = stateWith({
      tasks: [task({ id: "T001", node: "P5-N001", status: "blocked" })],
    });
    expect(diffForWatches(before, after).taskCloses).toEqual([
      { node: "P5-N001", status: "blocked" },
    ]);
  });

  it("names nothing for a task that was already closed (false)", () => {
    const before = stateWith({
      tasks: [task({ id: "T001", node: "P5-N001", status: "closed" })],
    });
    const after = stateWith({
      tasks: [
        task({ id: "T001", node: "P5-N001", status: "closed", summary: "y" }),
      ],
    });
    expect(diffForWatches(before, after).taskOpens).toEqual([]);
    expect(diffForWatches(before, after).taskCloses).toEqual([]);
  });
});

describe("diffForWatches: decision", () => {
  it("names an opened decision on a node (true)", () => {
    const before = stateWith({ decisions: [] });
    const after = stateWith({
      decisions: [decision({ id: "D001", node: "P5-N001", question: "q?" })],
    });
    expect(diffForWatches(before, after).decisionOpens).toEqual([
      { node: "P5-N001" },
    ]);
  });

  it("names a closed decision on a node (true)", () => {
    const before = stateWith({
      decisions: [decision({ id: "D001", node: "P5-N001", question: "q?" })],
    });
    const after = stateWith({
      decisions: [
        decision({
          id: "D001",
          node: "P5-N001",
          question: "q?",
          chosen: "yes",
        }),
      ],
    });
    expect(diffForWatches(before, after).decisionCloses).toEqual([
      { node: "P5-N001" },
    ]);
  });

  it("names nothing for a project decision (no node) (false)", () => {
    const before = stateWith({ decisions: [] });
    const after = stateWith({
      decisions: [decision({ id: "D001", node: null, question: "q?" })],
    });
    expect(diffForWatches(before, after).decisionOpens).toEqual([]);
  });

  it("catches a decision opened and closed on the parent by a verify close, not the check node", () => {
    // A verify task's own node is the hidden check node; closeOut moves
    // the *parent* to done. The diff must catch the parent regardless
    // of which node the task's own journal line names.
    const before = stateWith({
      nodes: [
        node({ id: "P5-N001", title: "parent", stage: "verifying" }),
        node({
          id: "P5-N001-check1",
          title: "check",
          stage: "verifying",
          kind: "check",
          parent: "P5-N001",
        }),
      ],
    });
    const after = stateWith({
      nodes: [
        node({
          id: "P5-N001",
          title: "parent",
          stage: "done",
          done: "2026-12-02",
        }),
        node({
          id: "P5-N001-check1",
          title: "check",
          stage: "done",
          kind: "check",
          parent: "P5-N001",
          done: "2026-12-02",
        }),
      ],
    });
    expect(diffForWatches(before, after).stageChanges).toEqual([
      { node: "P5-N001", from: "verifying", to: "done" },
      { node: "P5-N001-check1", from: "verifying", to: "done" },
    ]);
  });
});

describe("watchesToFire", () => {
  it("fires a stage watch when its node reaches a named stage", () => {
    const live = [watch({ condition: { type: "stage", stages: ["done"] } })];
    const diff = {
      stageChanges: [
        { node: "P5-N001", from: "executing" as const, to: "done" as const },
      ],
      taskOpens: [],
      taskCloses: [],
      decisionOpens: [],
      decisionCloses: [],
    };
    expect(watchesToFire(live, diff)).toEqual([
      { watch: live[0], cause: "stage reached done" },
    ]);
  });

  it("does not fire a stage watch for a stage outside its named set (false)", () => {
    const live = [watch({ condition: { type: "stage", stages: ["done"] } })];
    const diff = {
      stageChanges: [
        {
          node: "P5-N001",
          from: "executing" as const,
          to: "verifying" as const,
        },
      ],
      taskOpens: [],
      taskCloses: [],
      decisionOpens: [],
      decisionCloses: [],
    };
    expect(watchesToFire(live, diff)).toEqual([]);
  });

  it("fires an unnarrowed task watch on an open or a close", () => {
    const live = [watch({ condition: { type: "task" } })];
    const opened = watchesToFire(live, {
      stageChanges: [],
      taskOpens: [{ node: "P5-N001" }],
      taskCloses: [],
      decisionOpens: [],
      decisionCloses: [],
    });
    expect(opened).toEqual([{ watch: live[0], cause: "task opened" }]);
  });

  it("fires a status-narrowed task watch only for that status (true/false)", () => {
    const live = [watch({ condition: { type: "task", status: "blocked" } })];
    const matchedDiff = {
      stageChanges: [],
      taskOpens: [],
      taskCloses: [{ node: "P5-N001", status: "blocked" as const }],
      decisionOpens: [],
      decisionCloses: [],
    };
    expect(watchesToFire(live, matchedDiff)).toEqual([
      { watch: live[0], cause: "task closed blocked" },
    ]);
    const unmatchedDiff = {
      ...matchedDiff,
      taskCloses: [{ node: "P5-N001", status: "closed" as const }],
    };
    expect(watchesToFire(live, unmatchedDiff)).toEqual([]);
  });

  it("fires a decision watch on an open or a close, for its own node only", () => {
    const live = [watch({ node: "P5-N001", condition: { type: "decision" } })];
    const onNode = watchesToFire(live, {
      stageChanges: [],
      taskOpens: [],
      taskCloses: [],
      decisionOpens: [{ node: "P5-N001" }],
      decisionCloses: [],
    });
    expect(onNode).toEqual([{ watch: live[0], cause: "decision opened" }]);
    const elsewhere = watchesToFire(live, {
      stageChanges: [],
      taskOpens: [],
      taskCloses: [],
      decisionOpens: [{ node: "P5-N999" }],
      decisionCloses: [],
    });
    expect(elsewhere).toEqual([]);
  });

  it("never matches a pull-request watch through the diff (handled separately)", () => {
    const live = [watch({ condition: { type: "pull-request" } })];
    const diff = {
      stageChanges: [
        { node: "P5-N001", from: "executing" as const, to: "done" as const },
      ],
      taskOpens: [{ node: "P5-N001" }],
      taskCloses: [],
      decisionOpens: [],
      decisionCloses: [],
    };
    expect(watchesToFire(live, diff)).toEqual([]);
  });
});

describe("pullRequestWatchesToFire", () => {
  it("fires a node's pull-request watch with the given cause (true)", () => {
    const live = [
      watch({ node: "P5-N001", condition: { type: "pull-request" } }),
    ];
    expect(
      pullRequestWatchesToFire(live, "P5-N001", "pull request merged"),
    ).toEqual([{ watch: live[0], cause: "pull request merged" }]);
  });

  it("does not fire a pull-request watch on another node (false)", () => {
    const live = [
      watch({ node: "P5-N001", condition: { type: "pull-request" } }),
    ];
    expect(
      pullRequestWatchesToFire(live, "P5-N999", "pull request merged"),
    ).toEqual([]);
  });
});

describe("quietWatchesToFire", () => {
  const NOW = new Date("2026-12-02T12:00:00Z");

  it("fires once the node's last write is at least the stated minutes old (true)", () => {
    const live = [
      watch({
        node: "P5-N001",
        condition: { type: "quiet", minutes: 60 },
      }),
    ];
    const lastWriteByNode = new Map([["P5-N001", "2026-12-02T10:00:00Z"]]);
    expect(quietWatchesToFire(live, lastWriteByNode, NOW)).toEqual([
      { watch: live[0], cause: "quiet for 60 minutes" },
    ]);
  });

  it("does not fire before the stated minutes have passed (false)", () => {
    const live = [
      watch({
        node: "P5-N001",
        condition: { type: "quiet", minutes: 60 },
      }),
    ];
    const lastWriteByNode = new Map([["P5-N001", "2026-12-02T11:30:00Z"]]);
    expect(quietWatchesToFire(live, lastWriteByNode, NOW)).toEqual([]);
  });

  it("falls back to the watch's own setAt when the node has no state-written line", () => {
    const live = [
      watch({
        node: "P5-N001",
        condition: { type: "quiet", minutes: 60 },
        setAt: "2026-12-02T10:00:00Z",
      }),
    ];
    expect(quietWatchesToFire(live, new Map(), NOW)).toEqual([
      { watch: live[0], cause: "quiet for 60 minutes" },
    ]);
  });

  it("never matches a non-quiet watch", () => {
    const live = [watch({ condition: { type: "pull-request" } })];
    expect(quietWatchesToFire(live, new Map(), NOW)).toEqual([]);
  });
});
