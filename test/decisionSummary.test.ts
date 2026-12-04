import { describe, expect, it } from "vitest";

import { decisionSummaryText } from "../src/model/decisionSummary.js";
import { decision } from "./support/states.js";

/** A decision's one-line summary for the node panel's open-decisions
 * list (P5-N051, criterion 1). */

describe("decisionSummaryText", () => {
  it("uses the recorded summary when there is one", () => {
    const d = decision({
      id: "D001",
      question: "A long question that is not what the panel should show.",
      summary: "Which store holds the answers?",
    });
    expect(decisionSummaryText(d)).toBe("Which store holds the answers?");
  });

  it("falls back to the question's first sentence when there is no summary", () => {
    const d = decision({
      id: "D002",
      question:
        "Which store holds the answers? The second sentence is not shown.",
    });
    expect(decisionSummaryText(d)).toBe("Which store holds the answers?");
  });

  it("uses the whole question when it carries no sentence-ending punctuation", () => {
    const d = decision({ id: "D003", question: "pick one of the above" });
    expect(decisionSummaryText(d)).toBe("pick one of the above");
  });

  it("cuts a recorded summary at the 200-character bound, with an ellipsis", () => {
    const d = decision({
      id: "D004",
      question: "short question?",
      summary: "x".repeat(250),
    });
    const got = decisionSummaryText(d);
    expect(got.length).toBe(200);
    expect(got.endsWith("…")).toBe(true);
    expect(got.slice(0, 199)).toBe("x".repeat(199));
  });

  it("cuts a long first sentence at the same bound when there is no summary", () => {
    const d = decision({
      id: "D005",
      question: `${"y".repeat(250)}?`,
    });
    const got = decisionSummaryText(d);
    expect(got.length).toBe(200);
    expect(got.endsWith("…")).toBe(true);
  });
});
