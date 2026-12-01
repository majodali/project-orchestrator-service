import { describe, expect, it } from "vitest";

import { originsOfDecisions } from "../src/model/decisionOrigins.js";
import { decision } from "./support/states.js";

/** `originsOfDecisions` (P5-N007, C2): the task and session that
 * raised an open decision, read back from the journal's own
 * `state-written` lines, since the decision record itself carries
 * neither. */
describe("originsOfDecisions", () => {
  it("reads a decision_open line directly", () => {
    const d = decision({ id: "D001", question: "x", default: "yes" });
    const journal = [
      '{"ts":"t","event":"state-written","task":"T001","node":null,"session":"session_a","note":"decision_open D001: x"}',
    ].join("\n");
    expect(originsOfDecisions(journal, [d])).toEqual(
      new Map([["D001", { task: "T001", session: "session_a" }]]),
    );
  });

  it("finds a task_close line for a decision asked at close, by its rationale", () => {
    const d = decision({
      id: "D002",
      question: "x",
      default: "yes",
      rationale: "Asked by T050 at close.",
    });
    const journal = [
      '{"ts":"t","event":"state-written","task":"T050","node":"P1-N001","session":"session_b","note":"task_close T050 closed: did the thing"}',
    ].join("\n");
    expect(originsOfDecisions(journal, [d])).toEqual(
      new Map([["D002", { task: "T050", session: "session_b" }]]),
    );
  });

  it("answers null, null for a decision no line names", () => {
    const d = decision({ id: "D003", question: "x", default: "yes" });
    expect(originsOfDecisions("", [d])).toEqual(
      new Map([["D003", { task: null, session: null }]]),
    );
  });

  it("answers the task with no session when the task_close line it names carries none", () => {
    const d = decision({
      id: "D004",
      question: "x",
      default: "yes",
      rationale: "Asked by T060 at close.",
    });
    const journal =
      '{"ts":"t","event":"state-written","task":"T060","node":null,"session":null,"note":"task_close T060 blocked: stuck"}';
    expect(originsOfDecisions(journal, [d])).toEqual(
      new Map([["D004", { task: "T060", session: null }]]),
    );
  });

  it("ignores lines that are not state-written, and blank lines", () => {
    const d = decision({ id: "D005", question: "x", default: "yes" });
    const journal = [
      '{"ts":"t","event":"fired","node":"P1-N001","task":"trig_x"}',
      "",
      "not json",
      '{"ts":"t","event":"state-written","task":"T070","node":null,"session":"session_c","note":"decision_open D005: x"}',
    ].join("\n");
    expect(originsOfDecisions(journal, [d])).toEqual(
      new Map([["D005", { task: "T070", session: "session_c" }]]),
    );
  });
});
