import { describe, expect, it } from "vitest";

import { childrenOf } from "../src/model/check.js";
import {
  renderReviewFile,
  reviewFilePath,
  reviewRoundsOf,
} from "../src/model/reviewFile.js";
import type { State } from "../src/model/schema.js";
import { node, task } from "./support/states.js";

/**
 * The review round as a file (P6-N052): the pure round-counting and
 * rendering `closeTask` (src/model/loop.ts) builds on. The close's own
 * refusals and its wiring into the commit are tested at the httpApp
 * layer (test/reviewRoundFile.test.ts).
 */

function plan(): State {
  return {
    schema: 0,
    project: "majodali/project-orchestrator",
    nodes: [
      node({ id: "P1-N001", title: "A verifying node", stage: "verifying" }),
      node({
        id: "P1-N002",
        title: "Verification of the node above",
        kind: "check",
        stage: "specified",
        parent: "P1-N001",
      }),
      node({
        id: "P1-N003",
        title: "A node with no check node yet",
        stage: "specified",
      }),
    ],
    tasks: [
      task({ id: "T001", node: "P1-N001", step: "execute" }),
      task({ id: "T002", node: "P1-N002", step: "verify", status: "blocked" }),
      task({ id: "T003", node: "P1-N001", step: "execute" }),
      task({ id: "T004", node: "P1-N002", step: "verify", status: "open" }),
    ],
    decisions: [],
  };
}

describe("reviewRoundsOf", () => {
  it("numbers each verify task on the check node by its own position (criterion 4)", () => {
    const state = plan();
    const node1 = state.nodes.find((n) => n.id === "P1-N001")!;
    const rounds = reviewRoundsOf(state, node1, childrenOf(state));
    expect(rounds.map((r) => [r.round, r.task.id, r.checkNodeId])).toEqual([
      [1, "T002", "P1-N002"],
      [2, "T004", "P1-N002"],
    ]);
  });

  it("answers none for a node with no check-node child", () => {
    const state = plan();
    const node3 = state.nodes.find((n) => n.id === "P1-N003")!;
    expect(reviewRoundsOf(state, node3, childrenOf(state))).toEqual([]);
  });

  it("reads a check node's own rounds when given the check node directly (criterion 8)", () => {
    const state = plan();
    const check = state.nodes.find((n) => n.id === "P1-N002")!;
    const rounds = reviewRoundsOf(state, check, childrenOf(state));
    expect(rounds.map((r) => [r.round, r.task.id, r.checkNodeId])).toEqual([
      [1, "T002", "P1-N002"],
      [2, "T004", "P1-N002"],
    ]);
  });
});

describe("reviewFilePath", () => {
  it("joins the verified node, the round and the task (criterion 3)", () => {
    expect(reviewFilePath("P6-N052", 2, "T995")).toBe(
      "orchestration/reviews/P6-N052/2-T995.md",
    );
  });
});

describe("renderReviewFile", () => {
  it("opens with the fields in order, then the report verbatim (criterion 5)", () => {
    const content = renderReviewFile({
      verifiedNodeId: "P6-N052",
      checkNodeId: "P6-N098",
      taskId: "T995",
      status: "closed",
      session: "session-abc",
      model: "claude-sonnet-5",
      date: "2026-12-07",
      pullRequests: ["majodali/project-orchestrator-service#200"],
      report: "Every criterion holds. Checked by hand.",
    });
    const lines = content.split("\n");
    expect(lines[0]).toBe("Verified node: P6-N052");
    expect(lines[1]).toBe("Check node: P6-N098");
    expect(lines[2]).toBe("Task: T995");
    expect(lines[3]).toBe("Status: closed");
    expect(lines[4]).toBe("Session: session-abc");
    expect(lines[5]).toBe("Model: claude-sonnet-5");
    expect(lines[6]).toBe("Date: 2026-12-07");
    expect(lines[7]).toBe(
      "Pull requests: majodali/project-orchestrator-service#200",
    );
    expect(lines[8]).toBe("");
    expect(lines.slice(9).join("\n")).toBe(
      "Every criterion holds. Checked by hand.",
    );
  });

  it("renders a null session, model and empty pull requests plainly", () => {
    const content = renderReviewFile({
      verifiedNodeId: "P6-N052",
      checkNodeId: "P6-N098",
      taskId: "T995",
      status: "blocked",
      session: null,
      model: null,
      date: "2026-12-07",
      pullRequests: [],
      report: "Could not finish.",
    });
    expect(content).toContain("Session: none");
    expect(content).toContain("Model: none");
    expect(content).toContain("Pull requests: none");
  });
});
