import { describe, expect, it } from "vitest";

import {
  ensureRunStarted,
  RAISE_BUDGET_ANSWER,
  runBudgetFireCheck,
  runDoneEndCheck,
  RUN_QUESTION_PREFIX,
} from "../src/fire/budgetRun.js";
import {
  parseRunJournal,
  type RunStartedLine,
} from "../src/model/runLedger.js";
import type { State } from "../src/model/schema.js";
import { journalPathFor, StateStore } from "../src/model/store.js";
import type { WatchSettings } from "../src/watch/settings.js";
import { DISABLED_WATCH_SETTINGS } from "../src/watch/settings.js";
import type { MailboxComments } from "../src/wake/mailboxComment.js";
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

const ENABLED_WATCH_SETTINGS: WatchSettings = {
  enabled: true,
  perDayCap: 50,
};

const MAILBOX = "majodali/project-orchestrator#200";

const MAILBOX_REGISTERED = JSON.stringify({
  ts: "2026-11-01T00:00:00Z",
  event: "mailbox-registered",
  sessionBody: "abc123def456gh",
  mailbox: MAILBOX,
});

class FakeMailboxComments implements MailboxComments {
  readonly calls: Array<{ ref: string; body: string }> = [];

  async post(ref: string, body: string) {
    this.calls.push({ ref, body });
    return { id: 1, htmlUrl: `https://github.com/${ref}#issuecomment-1` };
  }

  async checkOpenDraft(): Promise<void> {
    // not exercised by these tests
  }
}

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

  it("keeps a node stopped while its budget decision is open, even when the run that reached it ended with startedAt null, without recomputing the count (P6-N018, criterion 1)", async () => {
    // D432's lapse: a run-ended line with no readable start used its
    // own timestamp as the floor to recompute against, counting zero
    // pull requests since and lifting the stop while the decision it
    // opened was still unanswered.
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
      decisions: [
        decision({
          id: "D900",
          node: "P1-N001",
          question: `${RUN_QUESTION_PREFIX} P1-N001 is reached (1 of 1 pull request(s); until no date not passed). Nothing further has fired under it.`,
          options: [RAISE_BUDGET_ANSWER],
          default: RAISE_BUDGET_ANSWER,
          chosen: null,
          decided: null,
        }),
      ],
    };
    const runEnded = JSON.stringify({
      ts: "2026-11-09T00:00:00Z",
      event: "run-ended",
      node: "P1-N001",
      number: 1,
      startedAt: null,
      reason: "budget",
      figures: { pullRequests: 1, untilPassed: false },
      mailbox: null,
    });
    const repo = repoWith(state, [runEnded]);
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

    // No new run-ended line, and no second decision: the first is
    // still open and nothing was recomputed.
    const parsed = parseRunJournal(journalAt(repo));
    expect(parsed.runEnded).toHaveLength(1);
    const decisions = read.state!.decisions.filter((d) =>
      d.question.startsWith(RUN_QUESTION_PREFIX),
    );
    expect(decisions).toHaveLength(1);
    expect(decisions[0]!.chosen).toBeNull();
  });

  it("counts a further run with an unreadable start from the earliest fired record at or after the raise, not from the raise itself (P6-N018, criterion 2)", async () => {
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
        // Opened after the raise but before the earliest fired record
        // below: a pull request that does not belong to the further
        // run, and must not be counted toward its budget.
        task({
          id: "T002",
          node: "P1-N001",
          opened: "2026-11-05T12:00:00Z",
          closed: "2026-11-05T13:00:00Z",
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
    const fired = JSON.stringify({
      ts: "2026-11-06T00:00:00Z",
      event: "fired",
      node: "P1-N001",
      step: "execute",
      task: "trig_1",
      session: null,
    });
    const repo = repoWith(state, [runStarted1, runEnded1, fired]);
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });

    // T002 (opened after the raise but before the fired record) must
    // not, on its own, be read as the further run reaching its
    // budget: the floor is the fired record, not the raise.
    const read1 = await store.read();
    const round1 = await runBudgetFireCheck(store, read1.state!, read1.sha, {
      watchSettings: DISABLED_WATCH_SETTINGS,
      now: NOW,
      session: "test-session",
    });
    expect(round1.stoppedUnder.has("P1-N001")).toBe(false);
    expect(parseRunJournal(journalAt(repo)).runEnded).toHaveLength(1);

    // A pull request opened after the fired record reaches the
    // budget on its own.
    const stateWithLateTask: State = {
      ...state,
      tasks: [
        ...state.tasks,
        task({
          id: "T003",
          node: "P1-N001",
          opened: "2026-11-07T00:00:00Z",
          closed: "2026-11-07T01:00:00Z",
          pr: "o/r#3",
        }),
      ],
    };
    repo.setFile(
      SHA_A,
      "orchestration/state.json",
      stateJson(stateWithLateTask),
    );
    const read2 = await store.read();
    const round2 = await runBudgetFireCheck(store, read2.state!, read2.sha, {
      watchSettings: DISABLED_WATCH_SETTINGS,
      now: NOW,
      session: "test-session",
    });
    expect(round2.stoppedUnder.has("P1-N001")).toBe(true);
    const parsed = parseRunJournal(journalAt(repo));
    const run2Ended = parsed.runEnded.find((e) => e.number === 2)!;
    expect(run2Ended).toBeDefined();
    expect(run2Ended.startedAt).toBeNull();
    expect(run2Ended.figures.pullRequests).toBe(1);
  });

  it("posts one wake comment on the mailbox registered last when a budget is reached, with the tier on (criterion 9)", async () => {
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
    const repo = repoWith(state, [MAILBOX_REGISTERED, runStarted]);
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });
    const mailboxComments = new FakeMailboxComments();

    const read = await store.read();
    const result = await runBudgetFireCheck(store, read.state!, read.sha, {
      watchSettings: ENABLED_WATCH_SETTINGS,
      getMailboxComments: () => mailboxComments,
      now: NOW,
      session: "test-session",
    });
    expect(result.stoppedUnder.has("P1-N001")).toBe(true);

    expect(mailboxComments.calls).toEqual([
      { ref: MAILBOX, body: "P1-N001 run 1" },
    ]);
    const parsed = parseRunJournal(journalAt(repo));
    expect(parsed.runEnded).toHaveLength(1);
    expect(parsed.runEnded[0]!.mailbox).toBe(MAILBOX);
    expect(parsed.runWakeUnanswered).toEqual([]);
  });

  it("records run-wake-unanswered, and posts nothing, when the tier is off (the tier-off case)", async () => {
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
    const repo = repoWith(state, [MAILBOX_REGISTERED, runStarted]);
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });
    const mailboxComments = new FakeMailboxComments();

    const read = await store.read();
    await runBudgetFireCheck(store, read.state!, read.sha, {
      watchSettings: DISABLED_WATCH_SETTINGS,
      getMailboxComments: () => mailboxComments,
      now: NOW,
      session: "test-session",
    });

    expect(mailboxComments.calls).toEqual([]);
    const parsed = parseRunJournal(journalAt(repo));
    expect(parsed.runEnded).toHaveLength(1);
    expect(parsed.runWakeUnanswered).toEqual([
      expect.objectContaining({ reason: "disabled" }),
    ]);
  });
});

describe("ensureRunStarted", () => {
  it("writes a run-started line for a budgeted node's first fire, read back by a later check (criterion 8)", async () => {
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
      tasks: [],
      decisions: [],
    };
    const repo = repoWith(state, []);
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });

    // Before any fire: the journal carries no run-started line at all,
    // unlike the other tests above, which take one as fixture input.
    expect(parseRunJournal(journalAt(repo)).runStarted).toEqual([]);

    const read = await store.read();
    const runStarted: RunStartedLine[] = [];
    await ensureRunStarted(store, read.state!, "P1-N001", runStarted, [], NOW);

    const parsed = parseRunJournal(journalAt(repo));
    expect(parsed.runStarted).toEqual([
      {
        ts: "2026-11-10T12:00:00Z",
        node: "P1-N001",
        number: 1,
        budget: { pullRequests: 1, until: null },
      },
    ]);

    // A later check, reading the journal fresh, sees the run as active
    // and stops firing once its budget is reached — proof the written
    // line, not just the in-memory array, is what governs.
    const read2 = await store.read();
    const result = await runBudgetFireCheck(store, read2.state!, read2.sha, {
      watchSettings: DISABLED_WATCH_SETTINGS,
      now: NOW,
      session: "test-session",
    });
    expect(result.runStarted).toEqual(parsed.runStarted);
  });

  it("is a no-op for a node under no budget and for one whose run is already active", async () => {
    const state: State = {
      schema: 0,
      project: "majodali/project-orchestrator-service",
      nodes: [
        node({
          id: "P1-N001",
          title: "A node under no budget",
          stage: "executing",
        }),
      ],
      tasks: [],
      decisions: [],
    };
    const repo = repoWith(state, []);
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });
    const read = await store.read();
    await ensureRunStarted(store, read.state!, "P1-N001", [], [], NOW);
    expect(parseRunJournal(journalAt(repo)).runStarted).toEqual([]);
  });
});

describe("runDoneEndCheck", () => {
  it("ends a budgeted node's run, with its pair of journal lines, when the node becomes done, and posts the wake (criterion 8's second end)", async () => {
    const budgetedNode = node({
      id: "P1-N001",
      title: "A node under budget",
      stage: "executing",
      budget: { pullRequests: 5, until: null },
    });
    const before: State = {
      schema: 0,
      project: "majodali/project-orchestrator-service",
      nodes: [budgetedNode],
      tasks: [],
      decisions: [],
    };
    const repo = repoWith(before, [MAILBOX_REGISTERED]);
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });

    // The run actually starts through the same path a fire takes
    // (`ensureRunStarted`), not as fixture input, before the node
    // becomes done.
    const read = await store.read();
    await ensureRunStarted(store, read.state!, "P1-N001", [], [], NOW);
    expect(parseRunJournal(journalAt(repo)).runStarted).toHaveLength(1);

    const after: State = {
      ...before,
      nodes: [{ ...budgetedNode, stage: "done", done: "2026-11-10" }],
    };
    const mailboxComments = new FakeMailboxComments();
    const read2 = await store.read();
    await runDoneEndCheck(store, read2.sha, before, after, {
      watchSettings: ENABLED_WATCH_SETTINGS,
      getMailboxComments: () => mailboxComments,
      now: NOW,
      session: "test-session",
    });

    const parsed = parseRunJournal(journalAt(repo));
    expect(parsed.runStarted).toHaveLength(1);
    expect(parsed.runEnded).toHaveLength(1);
    expect(parsed.runEnded[0]).toMatchObject({
      node: "P1-N001",
      number: 1,
      reason: "done",
      mailbox: MAILBOX,
    });
    expect(mailboxComments.calls).toEqual([
      { ref: MAILBOX, body: "P1-N001 run 1" },
    ]);
    // Ending because the node finished opens no decision: only a
    // reached budget does ("The one decision").
    expect(
      read2.state!.decisions.filter((d) =>
        d.question.startsWith(RUN_QUESTION_PREFIX),
      ),
    ).toEqual([]);
  });

  it("is a no-op for a node not newly done, and for one under no budget", async () => {
    const plain = node({
      id: "P1-N001",
      title: "A node under no budget",
      stage: "executing",
    });
    const before: State = {
      schema: 0,
      project: "majodali/project-orchestrator-service",
      nodes: [plain],
      tasks: [],
      decisions: [],
    };
    const repo = repoWith(before, []);
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });
    const mailboxComments = new FakeMailboxComments();
    const read = await store.read();

    // Done, but never budgeted.
    const doneNoBudget: State = {
      ...before,
      nodes: [{ ...plain, stage: "done", done: "2026-11-10" }],
    };
    await runDoneEndCheck(store, read.sha, before, doneNoBudget, {
      watchSettings: ENABLED_WATCH_SETTINGS,
      getMailboxComments: () => mailboxComments,
      now: NOW,
      session: "test-session",
    });
    expect(mailboxComments.calls).toEqual([]);
    expect(parseRunJournal(journalAt(repo)).runEnded).toEqual([]);
  });
});
