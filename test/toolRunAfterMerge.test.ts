import { describe, expect, it } from "vitest";

import {
  AFTER_MERGE_TOOL_READ_CAP,
  openAfterMergeToolRuns,
  toolRunAgeMinutes,
} from "../src/toolRun/afterMerge.js";
import type { ToolRunClosedLine, ToolRunLine } from "../src/toolRun/ledger.js";

/**
 * The after-merge tool point's own open-run derivation (P6-N007,
 * child A4), pure: the journal's `tool-run` and `tool-run-closed`
 * lines in, the still-open `afterMerge` ones out, oldest first.
 */

function open(
  overrides: Partial<ToolRunLine> & { identifier: string },
): ToolRunLine {
  return {
    ts: "2026-12-08T00:00:00Z",
    node: "P6-N059",
    task: "T1",
    point: "afterMerge",
    workflow: "ci.yml",
    dispatchedRef: "main",
    refHeadSha: "f".repeat(40),
    subjectCommit: "a".repeat(40),
    ...overrides,
  };
}

function close(
  identifier: string,
  verdict: ToolRunClosedLine["verdict"],
): ToolRunClosedLine {
  return { ts: "2026-12-08T00:01:00Z", identifier, verdict };
}

describe("openAfterMergeToolRuns", () => {
  it("answers nothing when the journal carries no tool-run line", () => {
    expect(openAfterMergeToolRuns([], [])).toEqual([]);
  });

  it("ignores a beforeClose or atVerify open: only afterMerge is this point's own", () => {
    const beforeClose = open({ identifier: "a", point: "beforeClose" });
    const atVerify = open({ identifier: "b", point: "atVerify" });
    expect(openAfterMergeToolRuns([beforeClose, atVerify], [])).toEqual([]);
  });

  it("answers an afterMerge open with no closing line", () => {
    const line = open({ identifier: "P6-N059:afterMerge:ci.yml@aaaaaaaaaaaa" });
    expect(openAfterMergeToolRuns([line], [])).toEqual([line]);
  });

  it("leaves out an afterMerge open that already has a closing line", () => {
    const line = open({ identifier: "x" });
    expect(openAfterMergeToolRuns([line], [close("x", "passed")])).toEqual([]);
  });

  it("answers the latest open when the same identifier opened twice, never twice over", () => {
    const first = open({ identifier: "x", ts: "2026-12-08T00:00:00Z" });
    const second = open({ identifier: "x", ts: "2026-12-08T00:05:00Z" });
    const out = openAfterMergeToolRuns([first, second], []);
    expect(out).toEqual([second]);
  });

  it("keeps file order (oldest merge first)", () => {
    const a = open({ identifier: "a", ts: "2026-12-08T00:00:00Z" });
    const b = open({ identifier: "b", ts: "2026-12-08T00:05:00Z" });
    expect(openAfterMergeToolRuns([a, b], [])).toEqual([a, b]);
  });
});

describe("toolRunAgeMinutes", () => {
  it("answers the minutes since the run's own ts", () => {
    const run = open({ identifier: "x", ts: "2026-12-08T00:00:00Z" });
    const now = new Date("2026-12-08T00:07:00Z");
    expect(toolRunAgeMinutes(run, now)).toBe(7);
  });
});

describe("AFTER_MERGE_TOOL_READ_CAP", () => {
  it("is its own budget, equal in size to the merge watch's but a separate constant", () => {
    expect(AFTER_MERGE_TOOL_READ_CAP).toBe(10);
  });
});
