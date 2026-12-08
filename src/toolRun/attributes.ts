/**
 * The tool's one input (P6-N007, child A2; docs/specs/
 * p6-n007-tool-points-on-a-node.md, Starting a tool, and reading its
 * verdict; the specification's correction 1): a `string` input named
 * `tool`, whose value is the JSON text of the node's attributes,
 * bounded at `TOOL_INPUT_BOUND_CHARS` (the acceptance record's own
 * bound, `src/model/schema.ts`'s `ACCEPTANCE_OUTPUT_BOUND_CHARS`).
 */

import type { ToolPoint } from "../model/schema.js";

export const TOOL_INPUT_BOUND_CHARS = 8000;

export interface ToolAttributesFence {
  readonly name: string;
  readonly include: readonly string[];
  readonly exclude: readonly string[];
}

export interface ToolAttributesAcceptanceCheck {
  readonly paths: readonly string[];
}

export interface ToolAttributesInput {
  readonly point: ToolPoint;
  readonly toolRun: string;
  readonly project: string;
  readonly node: string;
  readonly title: string;
  readonly stage: string;
  readonly repository: string;
  readonly task: string | null;
  readonly step: string | null;
  readonly pullRequest: string | null;
  readonly pullRequestNumber: number | null;
  readonly subjectCommit: string;
  readonly dispatchedRef: string;
  readonly fence: ToolAttributesFence | null;
  readonly acceptanceCheck: ToolAttributesAcceptanceCheck | null;
}

/** The full attributes object, `truncated` always `false`: built
 * first, so its JSON text can be measured against the bound. */
function fullAttributes(input: ToolAttributesInput): Record<string, unknown> {
  return {
    point: input.point,
    toolRun: input.toolRun,
    project: input.project,
    node: input.node,
    title: input.title,
    stage: input.stage,
    repository: input.repository,
    task: input.task,
    step: input.step,
    pullRequest: input.pullRequest,
    pullRequestNumber: input.pullRequestNumber,
    subjectCommit: input.subjectCommit,
    dispatchedRef: input.dispatchedRef,
    fence: input.fence,
    acceptanceCheck: input.acceptanceCheck,
    truncated: false,
  };
}

/**
 * The `tool` input's JSON text: under the bound, the full attributes;
 * over it, `fence.include`, `fence.exclude` and `acceptanceCheck.paths`
 * are each replaced by their count and `truncated` is `true` — no
 * identifying field is ever dropped, and the rest are bounded by the
 * node's own field bounds, so the text cannot still exceed the bound
 * once those three lists go (the specification, correction 1).
 */
export function buildToolInputText(input: ToolAttributesInput): {
  readonly text: string;
  readonly truncated: boolean;
} {
  const full = fullAttributes(input);
  const fullText = JSON.stringify(full);
  if (fullText.length <= TOOL_INPUT_BOUND_CHARS) {
    return { text: fullText, truncated: false };
  }
  const truncated = {
    ...full,
    fence: input.fence
      ? {
          name: input.fence.name,
          include: input.fence.include.length,
          exclude: input.fence.exclude.length,
        }
      : null,
    acceptanceCheck: input.acceptanceCheck
      ? { paths: input.acceptanceCheck.paths.length }
      : null,
    truncated: true,
  };
  return { text: JSON.stringify(truncated), truncated: true };
}
