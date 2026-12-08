import { describe, expect, it } from "vitest";

import { answerBytes, ANSWER_BUDGETS } from "../src/model/answerBudgets.js";
import {
  buildEnvelope,
  type EnvelopeStanding,
} from "../src/model/claimEnvelope.js";
import type { State } from "../src/model/schema.js";
import { decision, node, task } from "./support/states.js";

/**
 * The claim's envelope (P2-N081 §2-3, C2): `buildEnvelope` leans what
 * `task_next` and `task_open` answer besides the claimed node's own
 * record, then reduces it in the plan's stated order only as far as
 * the answer budget still requires, never dropping a standing
 * precedent by identifier. The full tool answers are exercised in
 * test/answerBudgets.test.ts; this file tests the function directly,
 * at byte thresholds the harness over an HTTP app cannot pin exactly.
 */

const ROOT = "P9-N001";
const CLAIMED = "P9-N002";
const OTHER = "P9-N003";

function baseState(extra: Partial<State> = {}): State {
  return {
    schema: 0,
    project: "majodali/project-orchestrator",
    nodes: [
      node({ id: ROOT, title: "The root", stage: "broken-down" }),
      node({
        id: CLAIMED,
        title: "The claimed node",
        stage: "specified",
        parent: ROOT,
      }),
      node({ id: OTHER, title: "An unrelated node", stage: "specified" }),
    ],
    tasks: [],
    decisions: [],
    ...extra,
  };
}

describe("buildEnvelope (P2-N081 §2-3, C2)", () => {
  it("leans the ancestors' decisions, cutting question and chosen, and leaves out one already in the standing block (criterion 5, F10)", () => {
    const longQuestion = "Q".repeat(200);
    const longChosen = "C".repeat(400);
    const state = baseState({
      decisions: [
        decision({
          id: "D100",
          node: ROOT,
          question: longQuestion,
          chosen: longChosen,
          decided: "2026-10-01",
          source: "docs/plans/x.md, decision 1",
          standing: false,
        }),
        decision({
          id: "RU-900",
          node: ROOT,
          question: "A precedent that also sits on the chain",
          chosen: "yes",
          decided: "2026-10-01",
          standing: true,
          source: "docs/rulings.md, RU-900",
        }),
      ],
    });
    const envelope = buildEnvelope(state, CLAIMED, {}, Infinity);
    expect(envelope.decisions.map((d) => d.id)).toEqual(["D100"]);
    const d100 = envelope.decisions[0]!;
    expect(d100.question).toHaveLength(120);
    expect(d100.chosen).toHaveLength(300);
    expect(d100.node).toBe(ROOT);
    expect(d100.decided).toBe("2026-10-01");
    expect(d100.source).toBe("docs/plans/x.md, decision 1");
    // RU-900 is standing and on the chain (F10): it is not repeated in
    // `decisions`, but it still answers in `standing`.
    expect(envelope.standing.map((s) => s.id)).toEqual(["RU-900"]);
  });

  it("carries every standing decision by identifier, wherever it arose, with exactly four keys, question cut to 100 and chosen to 250 (criterion 6)", () => {
    const state = baseState({
      decisions: [
        decision({
          id: "RU-001",
          node: null,
          question: "Q".repeat(150),
          chosen: "C".repeat(300),
          decided: "2026-08-26",
          standing: true,
          source: "docs/rulings.md, RU-001",
        }),
        decision({
          id: "RU-002",
          node: OTHER,
          question: "A short standing precedent on an unrelated node",
          chosen: "yes",
          decided: "2026-08-26",
          standing: true,
          source: "docs/rulings.md, RU-002",
        }),
        decision({
          id: "D200",
          node: null,
          question: "A one-off project decision, not a precedent",
          chosen: "yes",
          decided: "2026-08-26",
          standing: false,
        }),
      ],
    });
    const envelope = buildEnvelope(state, CLAIMED, {}, Infinity);
    expect(envelope.standing.map((s) => s.id).sort()).toEqual([
      "RU-001",
      "RU-002",
    ]);
    for (const s of envelope.standing) {
      expect(Object.keys(s).sort()).toEqual([
        "chosen",
        "id",
        "question",
        "source",
      ]);
    }
    const ru1 = envelope.standing.find((s) => s.id === "RU-001")!;
    expect(ru1.question).toHaveLength(100);
    expect(ru1.chosen).toHaveLength(250);
  });

  it("carries the five highest task identifiers, descending, and a count of the rest (criterion 7)", () => {
    const ids = Array.from(
      { length: 8 },
      (_, i) => `T${String(i + 1).padStart(3, "0")}`,
    );
    const state = baseState({
      // Pushed out of numeric order, so the envelope must sort them,
      // not merely answer file order.
      tasks: [...ids].reverse().map((id) => task({ id, node: CLAIMED })),
    });
    const envelope = buildEnvelope(state, CLAIMED, {}, Infinity);
    expect(envelope.tasks.map((t) => t.id)).toEqual([
      "T008",
      "T007",
      "T006",
      "T005",
      "T004",
    ]);
    expect(envelope.tasksOmitted).toBe(3);
  });

  it("carries a task's toolRuns, when it has any (P6-N007, child A3, criterion 9)", () => {
    const state = baseState({
      tasks: [
        task({
          id: "T001",
          node: CLAIMED,
          step: "verify",
          toolRuns: [
            {
              workflow: "verify.yml",
              pullRequest: `${OTHER}#1`,
              verdict: "passed",
            },
          ],
        }),
        task({ id: "T002", node: CLAIMED }),
      ],
    });
    const envelope = buildEnvelope(state, CLAIMED, {}, Infinity);
    const withTools = envelope.tasks.find((t) => t.id === "T001")!;
    const withoutTools = envelope.tasks.find((t) => t.id === "T002")!;
    expect(withTools.toolRuns).toEqual([
      { workflow: "verify.yml", pullRequest: `${OTHER}#1`, verdict: "passed" },
    ]);
    expect(withoutTools.toolRuns).toBeUndefined();
  });

  it("answers an empty envelope with no reduction when there is nothing to lean (baseline)", () => {
    const state = baseState();
    const envelope = buildEnvelope(
      state,
      CLAIMED,
      {},
      ANSWER_BUDGETS.claimEnvelope.bytes,
    );
    expect(envelope.tasks).toEqual([]);
    expect(envelope.tasksOmitted).toBe(0);
    expect(envelope.decisions).toEqual([]);
    expect(envelope.standing).toEqual([]);
    expect(envelope.shortened).toBeUndefined();
  });

  it("names what replaced a decision on the chain, and drops a replaced decision from standing in favour of its replacement (P2-N129)", () => {
    const state = baseState({
      decisions: [
        decision({
          id: "D300",
          node: ROOT,
          question: "An ancestor decision, later replaced?",
          chosen: "the old answer",
          decided: "2026-10-01",
          replacedBy: "D301",
        }),
        decision({
          id: "D301",
          node: ROOT,
          question: "An ancestor decision, later replaced?",
          chosen: "the new answer",
          decided: "2026-11-01",
          replaces: "D300",
        }),
        decision({
          id: "RU-910",
          node: ROOT,
          question: "A precedent, later replaced?",
          chosen: "the old precedent",
          decided: "2026-10-01",
          standing: true,
          replacedBy: "RU-911",
        }),
        decision({
          id: "RU-911",
          node: ROOT,
          question: "A precedent, later replaced?",
          chosen: "the new precedent",
          decided: "2026-11-01",
          standing: true,
          replaces: "RU-910",
        }),
      ],
    });
    const envelope = buildEnvelope(state, CLAIMED, {}, Infinity);
    const d300 = envelope.decisions.find((d) => d.id === "D300")!;
    expect(d300.replacedBy).toBe("D301");
    const d301 = envelope.decisions.find((d) => d.id === "D301")!;
    expect(d301.replacedBy).toBeUndefined();
    // The replaced precedent is no longer handed over as standing;
    // its replacement is.
    expect(envelope.standing.map((s) => s.id)).toEqual(["RU-911"]);
  });

  describe("the graded reduction (criterion 9)", () => {
    function heavyState(
      taskCount: number,
      decisionCount: number,
      standingCount: number,
    ): State {
      return baseState({
        tasks: Array.from({ length: taskCount }, (_, i) =>
          task({
            id: `T${String(i + 1).padStart(3, "0")}`,
            node: CLAIMED,
            summary: "S".repeat(200),
          }),
        ),
        decisions: [
          ...Array.from({ length: decisionCount }, (_, i) =>
            decision({
              id: `D${100 + i}`,
              node: ROOT,
              question: "Q".repeat(200),
              chosen: "C".repeat(400),
              decided: "2026-10-01",
              source: "docs/plans/x.md",
            }),
          ),
          ...Array.from({ length: standingCount }, (_, i) =>
            decision({
              id: `RU-${900 + i}`,
              node: i % 2 === 0 ? ROOT : null,
              question: "Q".repeat(200),
              chosen: "C".repeat(400),
              decided: "2026-10-01",
              standing: true,
              source: `docs/rulings.md, RU-${900 + i}`,
            }),
          ),
        ],
      });
    }

    it("reduces only the tasks when that alone clears the budget", () => {
      const state = heavyState(8, 0, 0);
      const baseline = buildEnvelope(state, CLAIMED, {}, Infinity);
      const baselineBytes = answerBytes(baseline);
      // One byte under the unreduced size: any reduction at all must
      // clear it, so exactly one stage fires.
      const envelope = buildEnvelope(state, CLAIMED, {}, baselineBytes - 1);
      expect(envelope.shortened).toEqual([
        "the tasks: kept only the most recent; read the rest with plan_read on the node",
      ]);
      expect(envelope.tasks).toHaveLength(1);
      expect(envelope.tasks[0]!.id).toBe("T008");
      expect(envelope.tasksOmitted).toBe(7);
      // Nothing else was touched.
      expect(envelope.decisions).toEqual(baseline.decisions);
      expect(envelope.standing).toEqual(baseline.standing);
    });

    it("runs every stage, never dropping a precedent by identifier, and says by how many bytes a tiny budget is still exceeded", () => {
      const state = heavyState(8, 6, 6);
      const standingIds = state.decisions
        .filter((d) => d.standing)
        .map((d) => d.id);
      const envelope = buildEnvelope(state, CLAIMED, {}, 1);
      expect(envelope.shortened).toEqual([
        "the tasks: kept only the most recent; read the rest with plan_read on the node",
        "the ancestors' decisions: chosen text and decided date dropped; read them in full with plan_read on the node named",
        "the standing decisions: chosen text cut to 120 characters; read one in full with plan_read on its node, or at its source when it names none",
        "the standing decisions: chosen text replaced by a pointer; read one in full with plan_read on its node",
        expect.stringMatching(
          /^every stage above is applied; the budget is still exceeded, by \d+ bytes$/,
        ),
      ]);
      // Every precedent is still named by identifier: none dropped.
      expect(envelope.standing.map((s) => s.id).sort()).toEqual(
        [...standingIds].sort(),
      );
      // Stage 2: the ancestors' decisions keep only id, node, question, source.
      for (const d of envelope.decisions) {
        expect(Object.keys(d).sort()).toEqual([
          "id",
          "node",
          "question",
          "source",
        ]);
      }
      // Stage 4: every precedent's chosen text is now a pointer, the
      // key set unchanged (F7).
      for (const s of envelope.standing as EnvelopeStanding[]) {
        expect(s.chosen).toMatch(/^read in full: /);
        expect(Object.keys(s).sort()).toEqual([
          "chosen",
          "id",
          "question",
          "source",
        ]);
      }
      const last = envelope.shortened![envelope.shortened!.length - 1]!;
      const overBy = Number(last.match(/by (\d+) bytes/)![1]);
      expect(overBy).toBeGreaterThan(0);
    });

    it("does not reduce a stage that has nothing left to cut", () => {
      // One task only: stage 1 has nothing to trim, so it is skipped
      // and never named in `shortened`, even though the answer starts
      // over budget from the standing block alone.
      const state = heavyState(1, 0, 20);
      const envelope = buildEnvelope(state, CLAIMED, {}, 1);
      expect(envelope.shortened).toBeDefined();
      expect(envelope.shortened).not.toContain(
        "the tasks: kept only the most recent; read the rest with plan_read on the node",
      );
      expect(envelope.tasksOmitted).toBe(0);
    });

    it("counts a claim's outer fields toward the budget, not just what this module returns (F6)", () => {
      // Over budget from `outerFields` alone: nothing here for the
      // envelope itself to lean from (one task, no decisions), yet the
      // reduction still has nothing to cut, so the answer is sent
      // whole and `shortened` says so (never silently truncated).
      const state = heavyState(1, 0, 0);
      const bare = buildEnvelope(state, CLAIMED, {}, Infinity);
      const bareBytes = answerBytes(bare);
      const outerFields = { warnings: "W".repeat(bareBytes + 500) };
      const envelope = buildEnvelope(
        state,
        CLAIMED,
        {},
        bareBytes + 1,
        outerFields,
      );
      expect(envelope.shortened).toEqual([
        expect.stringMatching(
          /^every stage above is applied; the budget is still exceeded, by \d+ bytes$/,
        ),
      ]);
    });
  });
});
