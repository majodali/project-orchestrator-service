import { describe, expect, it } from "vitest";

import {
  closeRefusedLine,
  parseCloseRefusedLines,
  parseStepOfferedLines,
  stepOfferedLine,
} from "../src/model/measuresLedger.js";

/**
 * The two journal events P5-N101 child 4 adds: round-trip tests for
 * their builders and parsers (store.ts and stateTools.ts write them;
 * src/model/projectMeasures.ts reads them back).
 */

describe("step-offered", () => {
  it("round-trips through its own builder and parser", () => {
    const line = stepOfferedLine({
      ts: "2026-10-30T09:00:00Z",
      node: "P1-N001",
      step: "execute",
    });
    expect(parseStepOfferedLines(line)).toEqual([
      { ts: "2026-10-30T09:00:00Z", node: "P1-N001", step: "execute" },
    ]);
  });

  it("skips a line that is not JSON, or missing a field", () => {
    const text = [
      "not json",
      JSON.stringify({ event: "step-offered", ts: "2026-10-30T09:00:00Z" }),
      stepOfferedLine({
        ts: "2026-10-30T09:00:00Z",
        node: "P1-N001",
        step: "verify",
      }),
    ].join("\n");
    expect(parseStepOfferedLines(text)).toEqual([
      { ts: "2026-10-30T09:00:00Z", node: "P1-N001", step: "verify" },
    ]);
  });
});

describe("close-refused", () => {
  it("round-trips through its own builder and parser", () => {
    const line = closeRefusedLine({
      ts: "2026-10-30T09:00:00Z",
      task: "T001",
      node: "P1-N001",
      session: "session one",
      reason: "refused: task T001 is stale, not open.",
    });
    expect(parseCloseRefusedLines(line)).toEqual([
      {
        ts: "2026-10-30T09:00:00Z",
        task: "T001",
        node: "P1-N001",
        session: "session one",
        reason: "refused: task T001 is stale, not open.",
      },
    ]);
  });

  it("answers null for a missing task, node or session, never throwing", () => {
    const line = closeRefusedLine({
      ts: "2026-10-30T09:00:00Z",
      task: null,
      node: null,
      session: null,
      reason: "refused: no task T999.",
    });
    expect(parseCloseRefusedLines(line)).toEqual([
      {
        ts: "2026-10-30T09:00:00Z",
        task: null,
        node: null,
        session: null,
        reason: "refused: no task T999.",
      },
    ]);
  });
});
