import { describe, expect, it } from "vitest";

import {
  idempotentResultLine,
  IDEMPOTENCY_WINDOW_MINUTES,
  matchingIdempotentResult,
  parseIdempotentResults,
} from "../src/model/idempotency.js";

/**
 * The idempotency ledger (P2-N171, criterion 3): a repeat call naming
 * the same tool and key, within ten minutes, is answered from its
 * `idempotent-result` line instead of running the write again.
 */

describe("parseIdempotentResults", () => {
  it("parses a line, skipping anything malformed or of another shape", () => {
    const text = [
      JSON.stringify({ event: "state-written", ts: "t" }),
      idempotentResultLine({
        ts: "2026-10-30T12:00:00Z",
        tool: "node_add",
        key: "abc",
        result: { nodeId: "P1-N001" },
      }),
      "not json",
      JSON.stringify({ event: "idempotent-result", ts: "t" }), // missing fields
    ].join("\n");
    expect(parseIdempotentResults(text)).toEqual([
      {
        ts: "2026-10-30T12:00:00Z",
        tool: "node_add",
        key: "abc",
        result: { nodeId: "P1-N001" },
      },
    ]);
  });

  it("answers empty for an empty journal", () => {
    expect(parseIdempotentResults("")).toEqual([]);
  });
});

describe("matchingIdempotentResult", () => {
  const NOW = new Date("2026-10-30T12:00:00Z");

  it("answers the matching line's own result", () => {
    const lines = parseIdempotentResults(
      idempotentResultLine({
        ts: "2026-10-30T11:55:00Z",
        tool: "node_add",
        key: "abc",
        result: { nodeId: "P1-N001" },
      }),
    );
    expect(matchingIdempotentResult(lines, "node_add", "abc", NOW)).toEqual({
      nodeId: "P1-N001",
    });
  });

  it("never matches another tool's use of the same key", () => {
    const lines = parseIdempotentResults(
      idempotentResultLine({
        ts: "2026-10-30T11:55:00Z",
        tool: "decision_close",
        key: "abc",
        result: { decisionId: "D001" },
      }),
    );
    expect(matchingIdempotentResult(lines, "node_add", "abc", NOW)).toBeNull();
  });

  it(`answers null once the line is ${IDEMPOTENCY_WINDOW_MINUTES} minutes old or more: a repeat then is a new request`, () => {
    const lines = parseIdempotentResults(
      idempotentResultLine({
        ts: "2026-10-30T11:50:00Z", // exactly 10 minutes before NOW
        tool: "node_add",
        key: "abc",
        result: { nodeId: "P1-N001" },
      }),
    );
    expect(matchingIdempotentResult(lines, "node_add", "abc", NOW)).toBeNull();
  });

  it("answers the latest matching line when a key was somehow used more than once", () => {
    const lines = [
      ...parseIdempotentResults(
        idempotentResultLine({
          ts: "2026-10-30T11:58:00Z",
          tool: "node_add",
          key: "abc",
          result: { nodeId: "FIRST" },
        }),
      ),
      ...parseIdempotentResults(
        idempotentResultLine({
          ts: "2026-10-30T11:59:00Z",
          tool: "node_add",
          key: "abc",
          result: { nodeId: "SECOND" },
        }),
      ),
    ];
    expect(matchingIdempotentResult(lines, "node_add", "abc", NOW)).toEqual({
      nodeId: "SECOND",
    });
  });
});
