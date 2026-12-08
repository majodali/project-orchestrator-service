import { describe, expect, it } from "vitest";

import {
  REVIEW_NODE_TITLE,
  acceptedAndDoneSinceReviewBefore,
  reviewBefore,
  reviewDue,
  reviewNodeInput,
} from "../src/model/improvementReview.js";
import { node } from "./support/states.js";
import type { ImprovementEntry, State } from "../src/model/schema.js";

/**
 * Whether the weekly improvement review is due (P5-N101, child 6,
 * plan criterion 12), tested on its own — the integration through
 * `review_due_check` is test/loopFixes.test.ts.
 */

const NOW = "2026-12-08T00:00:00Z";

function baseState(partial: Partial<State> = {}): State {
  return {
    schema: 0,
    project: "majodali/project-orchestrator-service",
    nodes: [],
    tasks: [],
    decisions: [],
    ...partial,
  };
}

function entry(partial: Partial<ImprovementEntry>): ImprovementEntry {
  return {
    id: "IE-1",
    at: NOW,
    source: "owner",
    by: "the owner, in the view",
    place: { node: "P1-N001" },
    text: "Friction.",
    ...partial,
  };
}

describe("reviewDue", () => {
  it("is due with no reviewParent set, naming that nothing has ever run", () => {
    const result = reviewDue(
      baseState(),
      { reviewParent: null, reviewIntervalDays: 7 },
      NOW,
    );
    expect(result).toEqual({
      due: true,
      existingOpenNode: null,
      reason: "no review has ever run",
    });
  });

  it("is due with a reviewParent set but no review node under it yet", () => {
    const state = baseState({
      nodes: [node({ id: "P1-N001", title: "Reviews", stage: "broken-down" })],
    });
    const result = reviewDue(
      state,
      { reviewParent: "P1-N001", reviewIntervalDays: 7 },
      NOW,
    );
    expect(result).toEqual({
      due: true,
      existingOpenNode: null,
      reason: "no review has ever run",
    });
  });

  it("names the open review instead of proposing a second one", () => {
    const state = baseState({
      nodes: [
        node({ id: "P1-N001", title: "Reviews", stage: "broken-down" }),
        node({
          id: "P1-N002",
          title: REVIEW_NODE_TITLE,
          stage: "executing",
          parent: "P1-N001",
          done: null,
        }),
      ],
    });
    const result = reviewDue(
      state,
      { reviewParent: "P1-N001", reviewIntervalDays: 7 },
      NOW,
    );
    expect(result).toEqual({
      due: true,
      existingOpenNode: "P1-N002",
      reason: "a review is already open",
    });
  });

  it("is not due inside the interval after the last review closed", () => {
    const state = baseState({
      nodes: [
        node({ id: "P1-N001", title: "Reviews", stage: "broken-down" }),
        node({
          id: "P1-N002",
          title: REVIEW_NODE_TITLE,
          stage: "done",
          parent: "P1-N001",
          done: "2026-12-05",
        }),
      ],
    });
    const result = reviewDue(
      state,
      { reviewParent: "P1-N001", reviewIntervalDays: 7 },
      NOW,
    );
    expect(result).toEqual({
      due: false,
      existingOpenNode: null,
      reason: "not due yet",
    });
  });

  it("is due once the interval has elapsed since the last review closed", () => {
    const state = baseState({
      nodes: [
        node({ id: "P1-N001", title: "Reviews", stage: "broken-down" }),
        node({
          id: "P1-N002",
          title: REVIEW_NODE_TITLE,
          stage: "done",
          parent: "P1-N001",
          done: "2026-12-01",
        }),
      ],
    });
    const result = reviewDue(
      state,
      { reviewParent: "P1-N001", reviewIntervalDays: 7 },
      NOW,
    );
    expect(result).toEqual({
      due: true,
      existingOpenNode: null,
      reason: "7 day(s) since the last review closed",
    });
  });

  it("is due at once when an open entry's place stopped a task, inside the interval", () => {
    const state = baseState({
      nodes: [
        node({ id: "P1-N001", title: "Reviews", stage: "broken-down" }),
        node({
          id: "P1-N002",
          title: REVIEW_NODE_TITLE,
          stage: "done",
          parent: "P1-N001",
          done: "2026-12-07",
        }),
      ],
      tasks: [
        {
          id: "T001",
          node: "P1-N001",
          step: "execute",
          status: "blocked",
          role: "implementer",
          model: null,
          session: null,
          tokens: { in: null, out: null },
          opened: "2026-12-07T00:00:00Z",
          closed: "2026-12-07T01:00:00Z",
          base: null,
          ref: null,
          pr: null,
          summary: "Could not finish.",
          notes: null,
          taken: "service",
        },
      ],
      improvements: [entry({ id: "IE-1", place: { task: "T001" } })],
    });
    const result = reviewDue(
      state,
      { reviewParent: "P1-N001", reviewIntervalDays: 7 },
      NOW,
    );
    expect(result).toEqual({
      due: true,
      existingOpenNode: null,
      reason: "an open entry's place stopped a task",
    });
  });

  it("ignores an entry whose own task is not stopped", () => {
    const state = baseState({
      nodes: [
        node({ id: "P1-N001", title: "Reviews", stage: "broken-down" }),
        node({
          id: "P1-N002",
          title: REVIEW_NODE_TITLE,
          stage: "done",
          parent: "P1-N001",
          done: "2026-12-07",
        }),
      ],
      tasks: [
        {
          id: "T001",
          node: "P1-N001",
          step: "execute",
          status: "closed",
          role: "implementer",
          model: null,
          session: null,
          tokens: { in: null, out: null },
          opened: "2026-12-07T00:00:00Z",
          closed: "2026-12-07T01:00:00Z",
          base: null,
          ref: null,
          pr: null,
          summary: "Finished fine.",
          notes: null,
          taken: "service",
        },
      ],
      improvements: [entry({ id: "IE-1", place: { task: "T001" } })],
    });
    const result = reviewDue(
      state,
      { reviewParent: "P1-N001", reviewIntervalDays: 7 },
      NOW,
    );
    expect(result).toEqual({
      due: false,
      existingOpenNode: null,
      reason: "not due yet",
    });
  });
});

describe("reviewNodeInput", () => {
  it("enters specified under reviewParent, with the review's own criteria", () => {
    const input = reviewNodeInput("P1-N001", "session_triager");
    expect(input).toMatchObject({
      parentId: "P1-N001",
      title: REVIEW_NODE_TITLE,
      stage: "specified",
      session: "session_triager",
    });
    expect(input.criteria).toHaveLength(5);
  });
});

describe("reviewBefore", () => {
  it("answers null for a node that is not a review node", () => {
    const state = baseState({
      nodes: [node({ id: "P1-N001", title: "Reviews", stage: "broken-down" })],
    });
    expect(reviewBefore(state, "P1-N001")).toBeNull();
  });

  it("answers null for the first review under its parent", () => {
    const state = baseState({
      nodes: [
        node({ id: "P1-N001", title: "Reviews", stage: "broken-down" }),
        node({
          id: "P1-N002",
          title: REVIEW_NODE_TITLE,
          stage: "executing",
          parent: "P1-N001",
          done: null,
        }),
      ],
    });
    expect(reviewBefore(state, "P1-N002")).toBeNull();
  });

  it("answers the nearest earlier done review sibling, by array order", () => {
    const state = baseState({
      nodes: [
        node({ id: "P1-N001", title: "Reviews", stage: "broken-down" }),
        node({
          id: "P1-N002",
          title: REVIEW_NODE_TITLE,
          stage: "done",
          parent: "P1-N001",
          done: "2026-12-01",
        }),
        node({
          id: "P1-N003",
          title: REVIEW_NODE_TITLE,
          stage: "done",
          parent: "P1-N001",
          done: "2026-12-08",
        }),
        node({
          id: "P1-N004",
          title: REVIEW_NODE_TITLE,
          stage: "executing",
          parent: "P1-N001",
          done: null,
        }),
      ],
    });
    expect(reviewBefore(state, "P1-N004")?.id).toBe("P1-N003");
    expect(reviewBefore(state, "P1-N003")?.id).toBe("P1-N002");
  });

  it("skips an open review sibling rather than naming it as the one before", () => {
    const state = baseState({
      nodes: [
        node({ id: "P1-N001", title: "Reviews", stage: "broken-down" }),
        node({
          id: "P1-N002",
          title: REVIEW_NODE_TITLE,
          stage: "done",
          parent: "P1-N001",
          done: "2026-12-01",
        }),
        node({
          id: "P1-N003",
          title: REVIEW_NODE_TITLE,
          stage: "broken-down",
          parent: "P1-N001",
          done: null,
        }),
        node({
          id: "P1-N004",
          title: REVIEW_NODE_TITLE,
          stage: "executing",
          parent: "P1-N001",
          done: null,
        }),
      ],
    });
    expect(reviewBefore(state, "P1-N004")?.id).toBe("P1-N002");
  });
});

describe("acceptedAndDoneSinceReviewBefore", () => {
  it("is empty with no review before", () => {
    const state = baseState({
      nodes: [
        node({ id: "P1-N001", title: "Reviews", stage: "broken-down" }),
        node({
          id: "P1-N002",
          title: REVIEW_NODE_TITLE,
          stage: "executing",
          parent: "P1-N001",
          done: null,
        }),
      ],
    });
    expect(acceptedAndDoneSinceReviewBefore(state, "P1-N002")).toEqual([]);
  });

  it("answers the done children of the round before, not an open one or a different parent's", () => {
    const state = baseState({
      nodes: [
        node({ id: "P1-N001", title: "Reviews", stage: "broken-down" }),
        node({
          id: "P1-N002",
          title: REVIEW_NODE_TITLE,
          stage: "done",
          parent: "P1-N001",
          done: "2026-12-01",
        }),
        node({
          id: "P1-N010",
          title: "Accepted proposal, done",
          stage: "done",
          parent: "P1-N002",
          done: "2026-12-03",
        }),
        node({
          id: "P1-N011",
          title: "Accepted proposal, not yet done",
          stage: "executing",
          parent: "P1-N002",
          done: null,
        }),
        node({
          id: "P1-N012",
          title: "Done, but not a child of the round before",
          stage: "done",
          parent: "P1-N001",
          done: "2026-12-02",
        }),
        node({
          id: "P1-N020",
          title: "Verification of Reviews",
          kind: "check",
          stage: "done",
          parent: "P1-N002",
          done: "2026-12-03",
        }),
        node({
          id: "P1-N003",
          title: REVIEW_NODE_TITLE,
          stage: "executing",
          parent: "P1-N001",
          done: null,
        }),
      ],
    });
    const accepted = acceptedAndDoneSinceReviewBefore(state, "P1-N003");
    expect(accepted.map((n) => n.id)).toEqual(["P1-N010"]);
  });
});
