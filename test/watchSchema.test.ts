import { describe, expect, it } from "vitest";

import {
  watchConditionSchema,
  describeCondition,
} from "../src/watch/schema.js";

/** The watch's own condition shapes (P5-N033, "The five conditions"). */
describe("watchConditionSchema", () => {
  it("accepts a stage condition naming at least one stage", () => {
    const parsed = watchConditionSchema.parse({
      type: "stage",
      stages: ["done", "verifying"],
    });
    expect(parsed).toEqual({ type: "stage", stages: ["done", "verifying"] });
  });

  it("refuses a stage condition naming no stage", () => {
    expect(() =>
      watchConditionSchema.parse({ type: "stage", stages: [] }),
    ).toThrow();
  });

  it("refuses an unknown stage", () => {
    expect(() =>
      watchConditionSchema.parse({ type: "stage", stages: ["bogus"] }),
    ).toThrow();
  });

  it("accepts a task condition with no status, matching any open or close", () => {
    expect(watchConditionSchema.parse({ type: "task" })).toEqual({
      type: "task",
    });
  });

  it("accepts a task condition narrowed to a close status", () => {
    expect(
      watchConditionSchema.parse({ type: "task", status: "blocked" }),
    ).toEqual({ type: "task", status: "blocked" });
  });

  it("refuses a task condition narrowed to 'open', not a close status", () => {
    expect(() =>
      watchConditionSchema.parse({ type: "task", status: "open" }),
    ).toThrow();
  });

  it("accepts the decision and pull-request conditions bare", () => {
    expect(watchConditionSchema.parse({ type: "decision" })).toEqual({
      type: "decision",
    });
    expect(watchConditionSchema.parse({ type: "pull-request" })).toEqual({
      type: "pull-request",
    });
  });

  it("accepts a quiet condition with a positive number of minutes", () => {
    expect(watchConditionSchema.parse({ type: "quiet", minutes: 60 })).toEqual({
      type: "quiet",
      minutes: 60,
    });
    expect(() =>
      watchConditionSchema.parse({ type: "quiet", minutes: 0 }),
    ).toThrow();
  });
});

describe("describeCondition", () => {
  it("names each condition in one sentence", () => {
    expect(describeCondition({ type: "stage", stages: ["done"] })).toBe(
      "reaches done",
    );
    expect(describeCondition({ type: "task" })).toBe("a task opens or closes");
    expect(describeCondition({ type: "task", status: "closed" })).toBe(
      "a task closes closed",
    );
    expect(describeCondition({ type: "decision" })).toBe(
      "a decision opens or closes",
    );
    expect(describeCondition({ type: "pull-request" })).toBe(
      "a pull request merges or its checks finish",
    );
    expect(describeCondition({ type: "quiet", minutes: 90 })).toBe(
      "nothing is written for 90 minutes",
    );
  });
});
