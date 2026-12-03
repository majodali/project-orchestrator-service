import { describe, expect, it } from "vitest";

import {
  RAISE_BUDGET_ANSWER,
  RUN_QUESTION_PREFIX,
  runBudgetFireCheck,
} from "../src/fire/budgetRun.js";
import { parseRunJournal } from "../src/model/runLedger.js";
import type { State } from "../src/model/schema.js";
import { journalPathFor, StateStore } from "../src/model/store.js";
import { DISABLED_WATCH_SETTINGS } from "../src/watch/settings.js";
import { decision, node, stateJson, task } from "./support/states.js";
import { FakeRepository, SHA_A } from "./support/view.js";

/**
 * `runBudgetFireCheck` (P6-N010, criteria 7 and 10 — the T584 rework):
 * a reached budget must stop firing under its node for as long as it
 * stays reached, not just for the one round that ends its run, and a
 * further run authorized and fired after that end is still found even
 * once its own `run-started` line has aged out of the journal window.
 */

const NOW = new Date("2026-11-10T12:00:00Z");

function repoWith(
  state: State,
  journalLines: readonly string[],
): FakeRepository {
  const repo = new FakeRepository();
  repo.heads.set("main", SHA_A);
  repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
  repo.setFile(SHA_A, journalPathFor(NOW), journalLines.join("\n") + "\n");
  return repo;
}

function journalAt(repo: FakeRepository): string {
  return repo.files.get(repo.heads.get("main")!)!.get(journalPathFor(NOW))!;
}

describe("runBudgetFireCheck", () => {
  it("keeps a reached budget's node stopped on the round after its run-ended line is written, and opens no second decision (criterion 7)", async () => {
    const state: State = {
      schema: 0,
      project: "majodali/project-orchestrator-service",
      nodes: [
        node({
          id: "P1-N001",
          title: "A node under budget",
          stage: "executing",
          budget: { pullRequests: 1, until: null },
        }),
      ],
      tasks: [
        task({
          id: "T001",
          node: "P1-N001",
          opened: "2026-11-02T00:00:00Z",
          closed: "2026-11-02T01:00:00Z",
          pr: "o/r#1",
        }),
      ],
      decisions: [],
    };
    const runStarted = JSON.stringify({
      ts: "2026-11-01T00:00:00Z",
      event: "run-started",
      node: "P1-N001",
      number: 1,
      budget: { pullRequests: 1, until: null },
    });
    const repo = repoWith(state, [runStarted]);
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });

    const read1 = await store.read();
    const round1 = await runBudgetFireCheck(store, read1.state!, read1.sha, {
      watchSettings: DISABLED_WATCH_SETTINGS,
      now: NOW,
      session: "test-session",
    });
    expect(round1.stoppedUnder.has("P1-N001")).toBe(true);

    const afterRound1 = parseRunJournal(journalAt(repo));
    expect(afterRound1.runEnded).toHaveLength(1);
    expect(afterRound1.runEnded[0]!.reason).toBe("budget");
    expect(afterRound1.runEnded[0]!.startedAt).toBe("2026-11-01T00:00:00Z");

    // A second check, with no answer to the one decision in between:
    // `activeRun` now answers undefined (the run has ended), which is
    // exactly the bug T584 named — the stop must not lapse.
    const read2 = await store.read();
    const round2 = await runBudgetFireCheck(store, read2.state!, read2.sha, {
      watchSettings: DISABLED_WATCH_SETTINGS,
      now: NOW,
      session: "test-session",
    });
    expect(round2.stoppedUnder.has("P1-N001")).toBe(true);

    const afterRound2 = parseRunJournal(journalAt(repo));
    expect(afterRound2.runEnded).toHaveLength(1);
    const decisions = read2.state!.decisions.filter((d) =>
      d.question.startsWith(RUN_QUESTION_PREFIX),
    );
    expect(decisions).toHaveLength(1);
  });

  it("finds a further run authorized and fired after the last run-ended line, even though its own run-started line is unreadable, and ends it with startedAt null (criterion 10)", async () => {
    const state: State = {
      schema: 0,
      project: "majodali/project-orchestrator-service",
      nodes: [
        node({
          id: "P1-N001",
          title: "A node under budget",
          stage: "executing",
          budget: { pullRequests: 1, until: null },
        }),
      ],
      tasks: [
        task({
          id: "T001",
          node: "P1-N001",
          opened: "2026-11-02T00:00:00Z",
          closed: "2026-11-02T01:00:00Z",
          pr: "o/r#1",
        }),
        // Opened after the owner raised the budget: proof run 2 fired,
        // even though no `run-started` line for it is in the journal
        // read below (it is treated as unreadable, P6-N010, F7).
        task({
          id: "T002",
          node: "P1-N001",
          opened: "2026-11-06T00:00:00Z",
          closed: "2026-11-06T01:00:00Z",
          pr: "o/r#2",
        }),
      ],
      decisions: [
        decision({
          id: "D900",
          node: "P1-N001",
          question: `${RUN_QUESTION_PREFIX} P1-N001 is reached (1 of 1 pull request(s); until no date not passed). Nothing further has fired under it.`,
          options: [RAISE_BUDGET_ANSWER],
          default: RAISE_BUDGET_ANSWER,
          chosen: RAISE_BUDGET_ANSWER,
          decided: "2026-11-05",
        }),
      ],
    };
    const runStarted1 = JSON.stringify({
      ts: "2026-11-01T00:00:00Z",
      event: "run-started",
      node: "P1-N001",
      number: 1,
      budget: { pullRequests: 1, until: null },
    });
    const runEnded1 = JSON.stringify({
      ts: "2026-11-03T00:00:00Z",
      event: "run-ended",
      node: "P1-N001",
      number: 1,
      startedAt: "2026-11-01T00:00:00Z",
      reason: "budget",
      figures: { pullRequests: 1, untilPassed: false },
      mailbox: null,
    });
    const repo = repoWith(state, [runStarted1, runEnded1]);
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });

    const read = await store.read();
    const result = await runBudgetFireCheck(store, read.state!, read.sha, {
      watchSettings: DISABLED_WATCH_SETTINGS,
      now: NOW,
      session: "test-session",
    });
    expect(result.stoppedUnder.has("P1-N001")).toBe(true);

    const parsed = parseRunJournal(journalAt(repo));
    expect(parsed.runEnded).toHaveLength(2);
    const run2Ended = parsed.runEnded.find((e) => e.number === 2)!;
    expect(run2Ended).toBeDefined();
    expect(run2Ended.startedAt).toBeNull();
    expect(run2Ended.reason).toBe("budget");
  });
});
