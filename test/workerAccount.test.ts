import { describe, expect, it } from "vitest";

import {
  blindRead,
  classifyDecisions,
  classifyDecisionsOfNode,
  verificationWindow,
  withholdDecisionRecord,
  withholdExecuteTaskAccount,
} from "../src/model/workerAccount.js";
import { WITHHELD } from "../src/review/settings.js";
import { decision, node, task } from "./support/states.js";
import type { State } from "../src/model/schema.js";

/**
 * The worker's account, withheld (P6-N069): one helper decides what a
 * blind read withholds, so the claim's own decisions block,
 * `plan_read` and `open_decisions` cannot drift.
 */

function stateWith(
  nodes: State["nodes"],
  tasks: State["tasks"] = [],
  decisions: State["decisions"] = [],
): State {
  return {
    schema: 0,
    project: "majodali/project-orchestrator",
    nodes,
    tasks,
    decisions,
    lines: { P1: { name: "The founding line", purpose: "Everything here." } },
  };
}

describe("classifyDecisions / classifyDecisionsOfNode (criteria 2 and 3)", () => {
  it("marks a decision worker-raised when its origin is an execute task on its own node", () => {
    const t = task({ id: "T003", node: "P1-N002", step: "execute" });
    const d = decision({
      id: "D900",
      node: "P1-N002",
      question: "Which way?",
      rationale: "Asked by T003 at close.",
    });
    const state = stateWith([], [t], [d]);
    const result = classifyDecisions(state, "");
    expect(result.get("D900")).toEqual({ withhold: true });
  });

  it("marks a decision worker-raised when its origin is read from the journal's decision_open line alone, with no rationale", () => {
    const t = task({ id: "T006", node: "P1-N002", step: "execute" });
    const d = decision({
      id: "D906",
      node: "P1-N002",
      question: "Which way?",
    });
    const state = stateWith([], [t], [d]);
    const journalText = JSON.stringify({
      event: "state-written",
      task: "T006",
      session: "session_worker",
      note: "decision_open D906: Which way?",
    });
    expect(classifyDecisions(state, journalText).get("D906")).toEqual({
      withhold: true,
    });
  });

  it("leaves a decision alone when its origin task is not an execute step", () => {
    const t = task({ id: "T001", node: "P1-N002", step: "plan" });
    const d = decision({
      id: "D901",
      node: "P1-N002",
      question: "Which way?",
      rationale: "Asked by T001 at close.",
    });
    const state = stateWith([], [t], [d]);
    expect(classifyDecisions(state, "").get("D901")).toEqual({
      withhold: false,
    });
  });

  it("leaves a decision alone when its origin task is an execute task on a different node", () => {
    const t = task({ id: "T003", node: "P1-N003", step: "execute" });
    const d = decision({
      id: "D902",
      node: "P1-N002",
      question: "Which way?",
      rationale: "Asked by T003 at close.",
    });
    const state = stateWith([], [t], [d]);
    expect(classifyDecisions(state, "").get("D902")!.withhold).toBe(false);
  });

  it("withholds fail closed when the origin cannot be read: neither rationale nor journal line", () => {
    const d = decision({
      id: "D903",
      node: "P1-N002",
      question: "Which way?",
    });
    const state = stateWith([], [], [d]);
    const result = classifyDecisions(state, "");
    expect(result.get("D903")!.withhold).toBe(true);
    expect(result.get("D903")!.reason).toContain("could not be read");
  });

  it("withholds fail closed when the rationale names a task no longer on the plan", () => {
    const d = decision({
      id: "D904",
      node: "P1-N002",
      question: "Which way?",
      rationale: "Asked by T999 at close.",
    });
    const state = stateWith([], [], [d]);
    const result = classifyDecisions(state, "");
    expect(result.get("D904")!.withhold).toBe(true);
    expect(result.get("D904")!.reason).toContain("T999");
  });

  it("classifyDecisionsOfNode restricts the classified set to one node, even one that would otherwise qualify", () => {
    const t = task({ id: "T003", node: "P1-N001", step: "execute" });
    const d = decision({
      id: "D905",
      node: "P1-N001",
      question: "Which way?",
      rationale: "Asked by T003 at close.",
    });
    const state = stateWith([], [t], [d]);
    expect(classifyDecisionsOfNode(state, "", "P1-N002").size).toBe(0);
    expect(
      classifyDecisionsOfNode(state, "", "P1-N001").get("D905")!.withhold,
    ).toBe(true);
  });
});

describe("withholdDecisionRecord (criteria 4, 12 and 13)", () => {
  it("replaces only the keys present, leaving the rest untouched", () => {
    const record = {
      id: "D900",
      node: "P1-N002",
      decided: "2026-12-01",
      source: null,
      question: "Which way?",
      options: ["a", "b"],
      default: "a",
      chosen: "a",
      rationale: "Asked by T003 at close.",
      ownerWords: null,
    };
    const out = withholdDecisionRecord(record);
    expect(out).toEqual({
      id: "D900",
      node: "P1-N002",
      decided: "2026-12-01",
      source: null,
      question: WITHHELD,
      options: WITHHELD,
      default: WITHHELD,
      chosen: WITHHELD,
      rationale: WITHHELD,
      ownerWords: WITHHELD,
    });
  });

  it("names the reason, when one is given, without touching a key the record lacks", () => {
    const record = {
      id: "D901",
      node: "P1-N002",
      nodeTitle: "The part to build",
      question: "Which way?",
      options: ["a"],
      default: "a",
      task: null,
      session: null,
    };
    const out = withholdDecisionRecord(record, "its origin could not be read");
    expect(out.originUnreadable).toBe("its origin could not be read");
    expect(out.chosen).toBeUndefined();
    expect(out.nodeTitle).toBe("The part to build");
  });
});

describe("withholdExecuteTaskAccount (criteria 9 and 10)", () => {
  it("withholds summary, notes and showcase of an execute task, present or not", () => {
    const t = task({
      id: "T003",
      node: "P1-N002",
      step: "execute",
      summary: "Built the part.",
      notes: null,
    });
    const out = withholdExecuteTaskAccount(t);
    expect(out.summary).toBe(WITHHELD);
    expect(out.notes).toBe(WITHHELD);
    expect(out.showcase).toBe(WITHHELD);
  });

  it("leaves a non-execute task untouched", () => {
    const t = task({
      id: "T001",
      node: "P1-N002",
      step: "plan",
      summary: "Planned the part.",
    });
    expect(withholdExecuteTaskAccount(t)).toEqual(t);
  });
});

describe("verificationWindow (criteria 7 and 11)", () => {
  function plan(): State["nodes"] {
    return [
      node({ id: "P1-N001", title: "Root", stage: "broken-down" }),
      node({
        id: "P1-N002",
        title: "Verified",
        stage: "verifying",
        parent: "P1-N001",
      }),
      node({
        id: "P1-N003",
        title: "Verification of Verified",
        kind: "check",
        stage: "specified",
        parent: "P1-N002",
      }),
      node({
        id: "P1-N004",
        title: "A done child",
        stage: "done",
        parent: "P1-N002",
        done: "2026-11-01",
      }),
    ];
  }

  it("finds the node's own open check node", () => {
    const state = stateWith(plan());
    expect(verificationWindow(state, "P1-N002").map((n) => n.id)).toEqual([
      "P1-N003",
    ]);
  });

  it("finds an ancestor's open check node — the higher review's case", () => {
    const state = stateWith(plan());
    expect(verificationWindow(state, "P1-N004").map((n) => n.id)).toEqual([
      "P1-N003",
    ]);
  });

  it("is empty for a node neither under verification nor below one", () => {
    const state = stateWith(plan());
    expect(verificationWindow(state, "P1-N001")).toEqual([]);
  });

  it("is empty once the check node is done", () => {
    const nodes = plan();
    nodes.find((n) => n.id === "P1-N003")!.stage = "done";
    const state = stateWith(nodes);
    expect(verificationWindow(state, "P1-N002")).toEqual([]);
  });
});

describe("blindRead (criteria 7, 8 and 11)", () => {
  function plan(): State["nodes"] {
    return [
      node({ id: "P1-N001", title: "Root", stage: "broken-down" }),
      node({
        id: "P1-N002",
        title: "Verified",
        stage: "verifying",
        parent: "P1-N001",
      }),
      node({
        id: "P1-N003",
        title: "Verification of Verified",
        kind: "check",
        stage: "specified",
        parent: "P1-N002",
      }),
    ];
  }

  function withOpenVerify(): State {
    return stateWith(
      plan(),
      [
        task({
          id: "T004",
          node: "P1-N003",
          step: "verify",
          status: "open",
          closed: null,
          session: "session_reviewer",
        }),
      ],
      [],
    );
  }

  it("is never blind with the setting off, whatever else holds", () => {
    const state = withOpenVerify();
    expect(blindRead(state, "P1-N002", "session_reviewer", false)).toEqual({
      blind: false,
    });
  });

  it("is never blind for a node neither under verification nor below one", () => {
    const state = withOpenVerify();
    expect(blindRead(state, "P1-N001", "session_reviewer", true)).toEqual({
      blind: false,
    });
  });

  it("withholds fail closed when no session is named", () => {
    const state = withOpenVerify();
    expect(blindRead(state, "P1-N002", undefined, true)).toEqual({
      blind: true,
      reason: "withheld for want of a session",
    });
  });

  it("is blind when the named session holds the open verify task", () => {
    const state = withOpenVerify();
    expect(blindRead(state, "P1-N002", "session_reviewer", true)).toEqual({
      blind: true,
    });
  });

  it("is not blind when a different session is named", () => {
    const state = withOpenVerify();
    expect(blindRead(state, "P1-N002", "session_other", true)).toEqual({
      blind: false,
    });
  });
});
