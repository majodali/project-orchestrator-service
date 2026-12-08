import { describe, expect, it } from "vitest";

import { criteriaOf } from "../src/model/criteriaFromNote.js";

/**
 * The rule that reads a node's criteria list from its note (node
 * P5-N091, docs/specs/p5-n091-criteria-table.md, "The rule").
 */

describe("criteriaOf", () => {
  it("reads Form A: a bare Criteria heading followed by N. items", () => {
    const note = "Some context first.\n\nCriteria.\n1. First.\n2. Second.";
    const result = criteriaOf(note);
    expect(result).toEqual({
      kind: "list",
      items: [
        { number: "1", text: "First." },
        { number: "2", text: "Second." },
      ],
    });
  });

  it("reads Form A with a trailing colon", () => {
    const note = "Criteria:\n1. First.\n2. Second.";
    expect(criteriaOf(note)).toEqual({
      kind: "list",
      items: [
        { number: "1", text: "First." },
        { number: "2", text: "Second." },
      ],
    });
  });

  it("reads a **Criteria** heading, wrapped in markdown bold", () => {
    const note = "**Criteria**\n1. First.\n2. Second.";
    expect(criteriaOf(note)).toEqual({
      kind: "list",
      items: [
        { number: "1", text: "First." },
        { number: "2", text: "Second." },
      ],
    });
  });

  it("reads Form A items written N)", () => {
    const note = "Criteria.\n1) First.\n2) Second.";
    expect(criteriaOf(note)).toEqual({
      kind: "list",
      items: [
        { number: "1", text: "First." },
        { number: "2", text: "Second." },
      ],
    });
  });

  it("joins a continuation line to the item above it with one space", () => {
    const note =
      "Criteria.\n1. First criterion, which\nruns onto a second line.\n2. Second.";
    expect(criteriaOf(note)).toEqual({
      kind: "list",
      items: [
        {
          number: "1",
          text: "First criterion, which runs onto a second line.",
        },
        { number: "2", text: "Second." },
      ],
    });
  });

  it("does not end the list at a blank line a further item follows", () => {
    const note = "Criteria.\n1. First.\n\n2. Second.\n\n\n3. Third.";
    expect(criteriaOf(note)).toEqual({
      kind: "list",
      items: [
        { number: "1", text: "First." },
        { number: "2", text: "Second." },
        { number: "3", text: "Third." },
      ],
    });
  });

  it("ends the list at a blank line no further item follows", () => {
    const note = "Criteria.\n1. First.\n2. Second.\n\nSomething else entirely.";
    expect(criteriaOf(note)).toEqual({
      kind: "list",
      items: [
        { number: "1", text: "First." },
        { number: "2", text: "Second." },
      ],
    });
  });

  it("reads Form B: a paragraph beginning Criteria. (1) ...", () => {
    const note =
      "Some context.\n\nCriteria. (1) First thing. (2) Second thing. (3) Third.\n\nMore context after.";
    expect(criteriaOf(note)).toEqual({
      kind: "list",
      items: [
        { number: "1", text: "First thing." },
        { number: "2", text: "Second thing." },
        { number: "3", text: "Third." },
      ],
    });
  });

  it("reads Form B with a leading colon", () => {
    const note = "Criteria: (1) First. (2) Second.";
    expect(criteriaOf(note)).toEqual({
      kind: "list",
      items: [
        { number: "1", text: "First." },
        { number: "2", text: "Second." },
      ],
    });
  });

  it("answers points-elsewhere for a Criteria line carrying text that is not a list", () => {
    const note =
      "Criteria: the specification's Criteria of child A, eleven items.\n\nMore prose below, naming no items here.";
    expect(criteriaOf(note)).toEqual({
      kind: "none",
      reason: "points-elsewhere",
    });
  });

  it("looks past a pointer line for a real list later in the note", () => {
    const note =
      "Criteria: see the plan for background.\n\nCriteria. (1) First. (2) Second.";
    expect(criteriaOf(note)).toEqual({
      kind: "list",
      items: [
        { number: "1", text: "First." },
        { number: "2", text: "Second." },
      ],
    });
  });

  it("answers numbering for a gap in the numbers", () => {
    const note = "Criteria.\n1. First.\n3. Third.";
    expect(criteriaOf(note)).toEqual({ kind: "none", reason: "numbering" });
  });

  it("answers numbering for a repeated number", () => {
    const note = "Criteria.\n1. First.\n1. First again.";
    expect(criteriaOf(note)).toEqual({ kind: "none", reason: "numbering" });
  });

  it("answers over-20 for a correctly sequential list of 21 items", () => {
    const lines = Array.from(
      { length: 21 },
      (_, i) => `${i + 1}. Item ${i + 1}.`,
    );
    const note = `Criteria.\n${lines.join("\n")}`;
    expect(criteriaOf(note)).toEqual({ kind: "none", reason: "over-20" });
  });

  it("answers a list of exactly 20 items", () => {
    const lines = Array.from(
      { length: 20 },
      (_, i) => `${i + 1}. Item ${i + 1}.`,
    );
    const note = `Criteria.\n${lines.join("\n")}`;
    const result = criteriaOf(note);
    expect(result.kind).toBe("list");
    if (result.kind === "list") expect(result.items).toHaveLength(20);
  });

  it("answers no-criteria-line for a note with no criteria line at all", () => {
    expect(
      criteriaOf("Just some prose about the node, no heading here."),
    ).toEqual({ kind: "none", reason: "no-criteria-line" });
  });

  it("answers no-criteria-line for a null note", () => {
    expect(criteriaOf(null)).toEqual({
      kind: "none",
      reason: "no-criteria-line",
    });
  });

  it("answers no-criteria-line for numbered lines with no Criteria heading", () => {
    expect(criteriaOf("1. First criterion\n2. Second criterion")).toEqual({
      kind: "none",
      reason: "no-criteria-line",
    });
  });

  it("does not mistake 'Criteria' inside a running sentence for a heading", () => {
    const note =
      "This chunk's work has Criteria here, not in that document. Nothing else names any items.";
    expect(criteriaOf(note)).toEqual({
      kind: "none",
      reason: "no-criteria-line",
    });
  });
});
