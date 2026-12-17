import { describe, expect, it } from "vitest";

import {
  DEFAULT_STANDING_CLOSES,
  checkApprovedByClose,
  parseStandingCloses,
} from "../src/model/standingCloses.js";
import type { State } from "../src/model/schema.js";
import { decision, node } from "./support/states.js";

/**
 * `decision_close`'s fourth authority (`approvedBy`, P2-N300): the
 * settings reader (specification §1, criterion 17) and the checks
 * against the cited decision, the pause and the close's own `chosen`
 * (specification §2, §3, criteria 2, 3, 5, 6, 9).
 */

describe("parseStandingCloses (criterion 17)", () => {
  it("answers the defaults when there is no settings file", () => {
    expect(parseStandingCloses(null)).toEqual(DEFAULT_STANDING_CLOSES);
  });

  it("answers the defaults when the file carries no standingCloses section", () => {
    expect(
      parseStandingCloses(JSON.stringify({ mergeRule: "on-green" })),
    ).toEqual(DEFAULT_STANDING_CLOSES);
  });

  it("replaces the citable set from standingCloses.citable", () => {
    expect(
      parseStandingCloses(
        JSON.stringify({ standingCloses: { citable: ["D900"] } }),
      ),
    ).toEqual({ citable: ["D900"], resumedAfter: [] });
  });

  it("reads resumedAfter alongside a replaced citable set", () => {
    expect(
      parseStandingCloses(
        JSON.stringify({
          standingCloses: { citable: ["D900"], resumedAfter: ["D901"] },
        }),
      ),
    ).toEqual({ citable: ["D900"], resumedAfter: ["D901"] });
  });

  it("refuses a standingCloses that is not an object, naming it", () => {
    expect(() =>
      parseStandingCloses(JSON.stringify({ standingCloses: 3 })),
    ).toThrow(/standingCloses is 3/);
  });

  it("refuses a citable that is not an array of decision identifiers, naming the key and what was found", () => {
    expect(() =>
      parseStandingCloses(JSON.stringify({ standingCloses: { citable: 3 } })),
    ).toThrow(
      /standingCloses\.citable is 3; must be an array of decision identifiers/,
    );
  });

  it("refuses a resumedAfter holding something other than decision identifiers", () => {
    expect(() =>
      parseStandingCloses(
        JSON.stringify({
          standingCloses: { resumedAfter: ["not-a-decision"] },
        }),
      ),
    ).toThrow(/standingCloses\.resumedAfter/);
  });

  it("throws on text that is not JSON", () => {
    expect(() => parseStandingCloses("{not json")).toThrow(/is not JSON/);
  });
});

function baseState(): State {
  return {
    schema: 0,
    project: "majodali/project-orchestrator-service",
    nodes: [node({ id: "P1-N001", title: "A node", stage: "specified" })],
    tasks: [],
    decisions: [
      decision({
        id: "D423",
        node: null,
        question: "May the assistant close low-risk decisions?",
        chosen: "yes",
        default: "yes",
        standing: true,
        decided: "2026-12-03",
      }),
      decision({
        id: "D760",
        node: "P1-N001",
        question: "A repeat question?",
        default: "acknowledge",
      }),
    ],
  };
}

describe("checkApprovedByClose (criteria 2, 3, 5, 6, 9)", () => {
  it("passes for a decision closed under a default-identical chosen, citing a citable precedent", () => {
    const state = baseState();
    state.decisions.find((d) => d.id === "D760")!.default = "acknowledge";
    expect(() =>
      checkApprovedByClose(
        state,
        { decisionId: "D760", approvedBy: "D423", chosen: "acknowledge" },
        DEFAULT_STANDING_CLOSES,
      ),
    ).not.toThrow();
  });

  it("refuses approvedBy naming no decision", () => {
    const state = baseState();
    expect(() =>
      checkApprovedByClose(
        state,
        { decisionId: "D760", approvedBy: "D999", chosen: "acknowledge" },
        DEFAULT_STANDING_CLOSES,
      ),
    ).toThrow(/approvedBy names D999, which is not a decision/);
  });

  it("refuses approvedBy naming a still-open decision", () => {
    const state = baseState();
    state.decisions.push(
      decision({ id: "D500", node: null, question: "x", default: "y" }),
    );
    expect(() =>
      checkApprovedByClose(
        state,
        { decisionId: "D760", approvedBy: "D500", chosen: "acknowledge" },
        { citable: ["D500"], resumedAfter: [] },
      ),
    ).toThrow(/approvedBy names D500, which is still open/);
  });

  it("refuses approvedBy naming a decision that is not standing", () => {
    const state = baseState();
    state.decisions.push(
      decision({
        id: "D501",
        node: null,
        question: "x",
        default: "y",
        chosen: "y",
        decided: "2026-12-01",
        standing: false,
      }),
    );
    expect(() =>
      checkApprovedByClose(
        state,
        { decisionId: "D760", approvedBy: "D501", chosen: "acknowledge" },
        { citable: ["D501"], resumedAfter: [] },
      ),
    ).toThrow(/approvedBy names D501, which is not standing/);
  });

  it("refuses approvedBy naming a decision carrying replacedBy", () => {
    const state = baseState();
    const cited = state.decisions.find((d) => d.id === "D423")!;
    cited.replacedBy = "D704";
    expect(() =>
      checkApprovedByClose(
        state,
        { decisionId: "D760", approvedBy: "D423", chosen: "acknowledge" },
        DEFAULT_STANDING_CLOSES,
      ),
    ).toThrow(
      /approvedBy names D423, which is replaced by D704, which governs/,
    );
  });

  it("refuses approvedBy naming a decision outside the citable set, naming the set", () => {
    const state = baseState();
    expect(() =>
      checkApprovedByClose(
        state,
        { decisionId: "D760", approvedBy: "D423", chosen: "acknowledge" },
        { citable: ["D704"], resumedAfter: [] },
      ),
    ).toThrow(/outside the citable set \(D704\)/);
  });

  it("refuses a close carrying standing: true", () => {
    const state = baseState();
    expect(() =>
      checkApprovedByClose(
        state,
        {
          decisionId: "D760",
          approvedBy: "D423",
          chosen: "acknowledge",
          standing: true,
        },
        DEFAULT_STANDING_CLOSES,
      ),
    ).toThrow(/may not carry standing: true/);
  });

  it("refuses a decision closed being closed with no default", () => {
    const state = baseState();
    state.decisions.find((d) => d.id === "D760")!.default = null;
    expect(() =>
      checkApprovedByClose(
        state,
        { decisionId: "D760", approvedBy: "D423", chosen: "acknowledge" },
        DEFAULT_STANDING_CLOSES,
      ),
    ).toThrow(/D760 carries no default/);
  });

  it("refuses chosen that differs from the decision's own default", () => {
    const state = baseState();
    expect(() =>
      checkApprovedByClose(
        state,
        { decisionId: "D760", approvedBy: "D423", chosen: "something else" },
        DEFAULT_STANDING_CLOSES,
      ),
    ).toThrow(/must choose the decision's own default/);
  });

  it("the pause: refuses every citing close once a citing close is reversed", () => {
    const state = baseState();
    const original = decision({
      id: "D200",
      node: "P1-N001",
      question: "x",
      default: "y",
      chosen: "y",
      decided: "2026-12-01",
      approvedBy: "D423",
    });
    const reversal = decision({
      id: "D201",
      node: "P1-N001",
      question: "x, reconsidered",
      default: "z",
      chosen: "z",
      decided: "2026-12-05",
      answeredBy: "view",
    });
    original.replacedBy = "D201";
    state.decisions.push(original, reversal);
    expect(() =>
      checkApprovedByClose(
        state,
        { decisionId: "D760", approvedBy: "D423", chosen: "acknowledge" },
        DEFAULT_STANDING_CLOSES,
      ),
    ).toThrow(
      /closes under a standing decision are paused: D200.*replaced by D201/,
    );
  });

  it("the pause lifts once resumedAfter names the replacement", () => {
    const state = baseState();
    const original = decision({
      id: "D200",
      node: "P1-N001",
      question: "x",
      default: "y",
      chosen: "y",
      decided: "2026-12-01",
      approvedBy: "D423",
    });
    const reversal = decision({
      id: "D201",
      node: "P1-N001",
      question: "x, reconsidered",
      default: "z",
      chosen: "z",
      decided: "2026-12-05",
      answeredBy: "view",
    });
    original.replacedBy = "D201";
    state.decisions.push(original, reversal);
    expect(() =>
      checkApprovedByClose(
        state,
        { decisionId: "D760", approvedBy: "D423", chosen: "acknowledge" },
        { citable: DEFAULT_STANDING_CLOSES.citable, resumedAfter: ["D201"] },
      ),
    ).not.toThrow();
  });
});
