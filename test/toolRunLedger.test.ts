import { describe, expect, it } from "vitest";

import {
  findToolRun,
  parseToolRunJournal,
  toolRunClosedLine,
  toolRunIdentifier,
  toolRunLine,
} from "../src/toolRun/ledger.js";

/**
 * The tool run's own journal shape (P6-N007, child A2, docs/specs/
 * p6-n007-tool-points-in-the-service.md, criterion 7): a `tool-run`
 * line opened by a dispatch, closed by one `tool-run-closed` line
 * carrying the verdict, derived from the journal alone.
 */

describe("toolRunIdentifier", () => {
  it("is <node>:<point>:<workflow>@<subject commit, first 12 characters>", () => {
    expect(
      toolRunIdentifier("P1-N002", "beforeClose", "ci.yml", "a".repeat(40)),
    ).toBe(`P1-N002:beforeClose:ci.yml@${"a".repeat(12)}`);
  });

  it("is a pure function of its key: the same inputs give the same identifier", () => {
    const first = toolRunIdentifier(
      "P1-N002",
      "beforeClose",
      "ci.yml",
      "b".repeat(40),
    );
    const second = toolRunIdentifier(
      "P1-N002",
      "beforeClose",
      "ci.yml",
      "b".repeat(40),
    );
    expect(first).toBe(second);
  });

  it("differs when the subject commit's first 12 characters differ", () => {
    const a = toolRunIdentifier(
      "P1-N002",
      "beforeClose",
      "ci.yml",
      "c".repeat(40),
    );
    const b = toolRunIdentifier(
      "P1-N002",
      "beforeClose",
      "ci.yml",
      "d" + "c".repeat(39),
    );
    expect(a).not.toBe(b);
  });
});

describe("parseToolRunJournal", () => {
  it("reads tool-run and tool-run-closed lines, skipping everything else", () => {
    const identifier = toolRunIdentifier(
      "P1-N002",
      "beforeClose",
      "ci.yml",
      "e".repeat(40),
    );
    const text = [
      '{"ts":"2026-12-07T10:00:00Z","event":"state-written","task":"T100","node":"P1-N002","note":"x"}',
      toolRunLine({
        ts: "2026-12-07T10:00:01Z",
        node: "P1-N002",
        task: "T200",
        point: "beforeClose",
        workflow: "ci.yml",
        dispatchedRef: "main",
        refHeadSha: "f".repeat(40),
        subjectCommit: "e".repeat(40),
        identifier,
      }),
      "not json at all",
      "",
      toolRunClosedLine({
        ts: "2026-12-07T10:00:05Z",
        identifier,
        verdict: "passed",
        runUrl: "https://github.com/majodali/x/actions/runs/1",
      }),
    ].join("\n");

    const parsed = parseToolRunJournal(text);
    expect(parsed.opens).toEqual([
      {
        ts: "2026-12-07T10:00:01Z",
        node: "P1-N002",
        task: "T200",
        point: "beforeClose",
        workflow: "ci.yml",
        dispatchedRef: "main",
        refHeadSha: "f".repeat(40),
        subjectCommit: "e".repeat(40),
        identifier,
      },
    ]);
    expect(parsed.closes).toEqual([
      {
        ts: "2026-12-07T10:00:05Z",
        identifier,
        verdict: "passed",
        runUrl: "https://github.com/majodali/x/actions/runs/1",
      },
    ]);
  });

  it("reads a null task as null, never dropping the line", () => {
    const identifier = toolRunIdentifier(
      "P1-N002",
      "beforeClose",
      "ci.yml",
      "e".repeat(40),
    );
    const text = toolRunLine({
      ts: "2026-12-07T10:00:01Z",
      node: "P1-N002",
      task: null,
      point: "beforeClose",
      workflow: "ci.yml",
      dispatchedRef: "main",
      refHeadSha: "f".repeat(40),
      subjectCommit: "e".repeat(40),
      identifier,
    });
    expect(parseToolRunJournal(text).opens[0]!.task).toBeNull();
  });

  it("skips a tool-run-closed line with an unknown verdict", () => {
    const text = JSON.stringify({
      event: "tool-run-closed",
      ts: "2026-12-07T10:00:05Z",
      identifier: "P1-N002:beforeClose:ci.yml@aaaaaaaaaaaa",
      verdict: "made-up",
    });
    expect(parseToolRunJournal(text).closes).toEqual([]);
  });
});

describe("findToolRun", () => {
  it("answers null for both when nothing matches the identifier", () => {
    const result = findToolRun({ opens: [], closes: [] }, "no-such-id");
    expect(result).toEqual({ open: null, close: null });
  });

  it("answers the latest open line and the matching close", () => {
    const identifier = toolRunIdentifier(
      "P1-N002",
      "beforeClose",
      "ci.yml",
      "e".repeat(40),
    );
    const earlier = {
      ts: "2026-12-07T10:00:01Z",
      node: "P1-N002",
      task: "T200",
      point: "beforeClose" as const,
      workflow: "ci.yml",
      dispatchedRef: "main",
      refHeadSha: "f".repeat(40),
      subjectCommit: "e".repeat(40),
      identifier,
    };
    const later = { ...earlier, ts: "2026-12-07T10:00:02Z" };
    const close = {
      ts: "2026-12-07T10:00:05Z",
      identifier,
      verdict: "passed" as const,
    };
    const result = findToolRun(
      { opens: [earlier, later], closes: [close] },
      identifier,
    );
    expect(result.open).toEqual(later);
    expect(result.close).toEqual(close);
  });
});
