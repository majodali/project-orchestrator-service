import { describe, expect, it } from "vitest";

import {
  hashArgs,
  idempotentResultLine,
  IDEMPOTENCY_WINDOW_MINUTES,
  latestIdempotentResultLine,
  matchingIdempotentResult,
  parseIdempotentResults,
} from "../src/model/idempotency.js";

/**
 * The idempotency ledger (P2-N171 criterion 3; P2-N206 criteria 1-2): a
 * repeat call naming the same tool and key, within ten minutes, is
 * answered from its `idempotent-result` line instead of running the
 * write again; the same key naming a line whose `argsHash` differs is a
 * different call reusing the key.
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

describe("hashArgs", () => {
  it("hashes the same arguments the same way whatever order their keys were given in", () => {
    expect(hashArgs({ a: 1, b: { c: 2, d: 3 } })).toBe(
      hashArgs({ b: { d: 3, c: 2 }, a: 1 }),
    );
  });

  it("hashes different arguments differently", () => {
    expect(hashArgs({ a: 1 })).not.toBe(hashArgs({ a: 2 }));
  });

  it("ignores a key's own undefined value, the same as JSON.stringify would", () => {
    expect(hashArgs({ a: 1, b: undefined })).toBe(hashArgs({ a: 1 }));
  });
});

describe("latestIdempotentResultLine (criterion 2)", () => {
  const NOW = new Date("2026-10-30T12:00:00Z");

  it("carries the line's own argsHash through parsing", () => {
    const lines = parseIdempotentResults(
      idempotentResultLine({
        ts: "2026-10-30T11:55:00Z",
        tool: "node_add",
        key: "abc",
        argsHash: hashArgs({ title: "A node" }),
        result: { nodeId: "P1-N001" },
      }),
    );
    expect(latestIdempotentResultLine(lines, "node_add", "abc", NOW)).toEqual({
      ts: "2026-10-30T11:55:00Z",
      tool: "node_add",
      key: "abc",
      argsHash: hashArgs({ title: "A node" }),
      result: { nodeId: "P1-N001" },
    });
  });

  it("carries no argsHash for a line written before this field existed", () => {
    const lines = parseIdempotentResults(
      idempotentResultLine({
        ts: "2026-10-30T11:55:00Z",
        tool: "node_add",
        key: "abc",
        result: { nodeId: "P1-N001" },
      }),
    );
    expect(
      latestIdempotentResultLine(lines, "node_add", "abc", NOW)!.argsHash,
    ).toBeUndefined();
  });
});
