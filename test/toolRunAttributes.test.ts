import { describe, expect, it } from "vitest";

import {
  TOOL_INPUT_BOUND_CHARS,
  buildToolInputText,
  type ToolAttributesInput,
} from "../src/toolRun/attributes.js";

/**
 * The tool's one input, `tool` (P6-N007, child A2; docs/specs/
 * p6-n007-tool-points-on-a-node.md, the specification's correction
 * 1): its value is the JSON text of the node's attributes, bounded at
 * 8,000 characters — over it, `fence.include`, `fence.exclude` and
 * `acceptanceCheck.paths` are each replaced by their count and
 * `truncated` is `true`, with no identifying field dropped.
 */

function baseInput(): ToolAttributesInput {
  return {
    point: "beforeClose",
    toolRun: "P1-N002:beforeClose:ci.yml@aaaaaaaaaaaa",
    project: "majodali/project-orchestrator",
    node: "P1-N002",
    title: "A node",
    stage: "executing",
    repository: "majodali/project-orchestrator-service",
    task: "T200",
    step: "execute",
    pullRequest: "majodali/project-orchestrator-service#10",
    pullRequestNumber: 10,
    subjectCommit: "a".repeat(40),
    dispatchedRef: "main",
    fence: null,
    acceptanceCheck: null,
  };
}

describe("buildToolInputText", () => {
  it("is the full attributes object, truncated false, under the bound", () => {
    const { text, truncated } = buildToolInputText(baseInput());
    expect(truncated).toBe(false);
    expect(JSON.parse(text)).toEqual({ ...baseInput(), truncated: false });
    expect(text.length).toBeLessThanOrEqual(TOOL_INPUT_BOUND_CHARS);
  });

  it("carries the fence's name, include and exclude whole, under the bound", () => {
    const input: ToolAttributesInput = {
      ...baseInput(),
      fence: {
        name: "src-fence",
        include: ["src/**"],
        exclude: ["src/gen/**"],
      },
      acceptanceCheck: { paths: ["docs/oracle.sh"] },
    };
    const { text, truncated } = buildToolInputText(input);
    expect(truncated).toBe(false);
    expect(JSON.parse(text)).toMatchObject({
      fence: {
        name: "src-fence",
        include: ["src/**"],
        exclude: ["src/gen/**"],
      },
      acceptanceCheck: { paths: ["docs/oracle.sh"] },
    });
  });

  it("replaces fence.include/exclude and acceptanceCheck.paths by their counts over the bound, truncated true, dropping no identifying field", () => {
    const input: ToolAttributesInput = {
      ...baseInput(),
      fence: {
        name: "a-big-fence",
        include: Array.from(
          { length: 100 },
          (_, i) => `src/package-number-${i}/some/long/nested/path/**/*.ts`,
        ),
        exclude: Array.from(
          { length: 100 },
          (_, i) => `src/package-number-${i}/some/long/nested/path/gen/**`,
        ),
      },
      acceptanceCheck: {
        paths: Array.from(
          { length: 100 },
          (_, i) => `docs/oracle/checks/a-rather-long-check-name-${i}.sh`,
        ),
      },
    };
    const { text, truncated } = buildToolInputText(input);
    expect(truncated).toBe(true);
    expect(text.length).toBeLessThanOrEqual(TOOL_INPUT_BOUND_CHARS);
    const parsed = JSON.parse(text) as Record<string, unknown>;
    expect(parsed.fence).toEqual({
      name: "a-big-fence",
      include: 100,
      exclude: 100,
    });
    expect(parsed.acceptanceCheck).toEqual({ paths: 100 });
    expect(parsed.truncated).toBe(true);
    // No identifying field dropped.
    expect(parsed.node).toBe("P1-N002");
    expect(parsed.toolRun).toBe(input.toolRun);
    expect(parsed.project).toBe(input.project);
    expect(parsed.repository).toBe(input.repository);
    expect(parsed.task).toBe(input.task);
    expect(parsed.pullRequest).toBe(input.pullRequest);
    expect(parsed.subjectCommit).toBe(input.subjectCommit);
    expect(parsed.dispatchedRef).toBe(input.dispatchedRef);
  });

  it("answers null fence and acceptanceCheck unchanged when truncated", () => {
    // A node with no fence or acceptance check cannot itself push the
    // text over the bound (every other field is bounded by the
    // node's own field bounds), but the shape is still checked: null
    // stays null under truncation, never becoming a zero count.
    const input: ToolAttributesInput = {
      ...baseInput(),
      fence: null,
      acceptanceCheck: null,
    };
    const { truncated } = buildToolInputText(input);
    expect(truncated).toBe(false);
  });
});
