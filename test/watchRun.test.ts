import { describe, expect, it } from "vitest";

import { journalPathFor, StateStore } from "../src/model/store.js";
import type { WriteDiff } from "../src/watch/decide.js";
import { parseWatchJournal } from "../src/watch/ledger.js";
import {
  runPullRequestWatchCheck,
  runQuietWatchCheck,
  runWatchCheck,
} from "../src/watch/run.js";
import type { MailboxComments } from "../src/wake/mailboxComment.js";
import { sampleState, stateJson } from "./support/states.js";
import { FakeRepository, SHA_A } from "./support/view.js";

const NOW = new Date("2026-12-02T00:00:00Z");

/**
 * The watch check (P5-N043, criteria 4, 5, 6 and 14): the I/O glue
 * around `src/watch/decide.ts`.
 */

class FakeMailboxComments implements MailboxComments {
  readonly calls: Array<{ ref: string; body: string }> = [];
  refuse: Error | undefined;

  async post(ref: string, body: string) {
    this.calls.push({ ref, body });
    if (this.refuse) throw this.refuse;
    return { id: 1, htmlUrl: `https://github.com/${ref}#issuecomment-1` };
  }

  async checkOpenDraft(): Promise<void> {
    // not exercised by these tests
  }
}

const EMPTY_DIFF: WriteDiff = {
  stageChanges: [],
  taskOpens: [],
  taskCloses: [],
  decisionOpens: [],
  decisionCloses: [],
};

const WATCH_SET_LINE = JSON.stringify({
  ts: "2026-12-01T12:00:00Z",
  event: "watch-set",
  id: "WA-001",
  node: "P1-N001",
  condition: { type: "stage", stages: ["done"] },
  session: "session_abc123def456gh",
  sessionBody: "abc123def456gh",
  mailbox: "majodali/project-orchestrator#149",
  reason: "notify when done",
  expiresAt: "2026-12-02T12:00:00Z",
  repeating: false,
});

function repoWith(
  journal: string,
  settings: { enabled: boolean; perDayCap?: number } = {
    enabled: true,
    perDayCap: 2,
  },
): FakeRepository {
  const repo = new FakeRepository();
  repo.heads.set("main", SHA_A);
  repo.setFile(SHA_A, "orchestration/state.json", stateJson(sampleState()));
  repo.setFile(
    SHA_A,
    "orchestration/orchestrator.json",
    JSON.stringify({ watch: settings }),
  );
  repo.setFile(
    SHA_A,
    journalPathFor(NOW),
    journal === "" ? "" : journal + "\n",
  );
  return repo;
}

function runtimeOver(repo: FakeRepository, mailboxComments: MailboxComments) {
  return {
    settingsReader: repo,
    getMailboxComments: () => mailboxComments,
    now: () => NOW,
  };
}

describe("runWatchCheck", () => {
  it("fires a matched watch: the watch-fired line before the GitHub call, the body carrying only the identifier (criteria 5 and 6)", async () => {
    const repo = repoWith(WATCH_SET_LINE);
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });
    const mailboxComments = new FakeMailboxComments();
    const diff: WriteDiff = {
      ...EMPTY_DIFF,
      stageChanges: [{ node: "P1-N001", from: "executing", to: "done" }],
    };
    await runWatchCheck(store, runtimeOver(repo, mailboxComments), diff);

    expect(mailboxComments.calls).toEqual([
      { ref: "majodali/project-orchestrator#149", body: "WA-001" },
    ]);
    const journalText = await store.readJournalAt(await store.headSha());
    const parsed = parseWatchJournal(journalText);
    expect(parsed.watchFired).toHaveLength(1);
    expect(parsed.watchFired[0]).toMatchObject({
      id: "WA-001",
      node: "P1-N001",
      cause: "stage reached done",
    });
    expect(parsed.watchUnanswered).toEqual([]);
  });

  it("writes watch-fired before calling GitHub, not after (criterion 5)", async () => {
    const repo = repoWith(WATCH_SET_LINE);
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });
    let firedLineSeenBeforeCall = false;
    const orderCheckingMailboxComments: MailboxComments = {
      async post(ref: string, body: string) {
        const parsed = parseWatchJournal(
          await store.readJournalAt(await store.headSha()),
        );
        firedLineSeenBeforeCall = parsed.watchFired.some((f) => f.id === body);
        return { id: 1, htmlUrl: `https://github.com/${ref}#issuecomment-1` };
      },
      async checkOpenDraft() {},
    };
    const diff: WriteDiff = {
      ...EMPTY_DIFF,
      stageChanges: [{ node: "P1-N001", from: "executing", to: "done" }],
    };
    await runWatchCheck(
      store,
      runtimeOver(repo, orderCheckingMailboxComments),
      diff,
    );

    expect(firedLineSeenBeforeCall).toBe(true);
  });

  it("a crash between the watch-fired line and the GitHub call loses the wake rather than posting twice: the next check never retries it (criterion 5)", async () => {
    const firedButUncalled = JSON.stringify({
      ts: "2026-12-01T23:00:00Z",
      event: "watch-fired",
      id: "WA-001",
      node: "P1-N001",
      mailbox: "majodali/project-orchestrator#149",
      cause: "stage reached done",
    });
    // As if the process had already appended watch-fired and then
    // crashed before the GitHub call ever ran (or before its result
    // was recorded): no watch-unanswered line follows.
    const repo = repoWith([WATCH_SET_LINE, firedButUncalled].join("\n"));
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });
    const mailboxComments = new FakeMailboxComments();
    const diff: WriteDiff = {
      ...EMPTY_DIFF,
      stageChanges: [{ node: "P1-N001", from: "executing", to: "done" }],
    };
    await runWatchCheck(store, runtimeOver(repo, mailboxComments), diff);

    expect(mailboxComments.calls).toEqual([]);
    const parsed = parseWatchJournal(
      await store.readJournalAt(await store.headSha()),
    );
    expect(parsed.watchFired).toHaveLength(1);
    expect(parsed.watchUnanswered).toEqual([]);
  });

  it("still writes watch-fired, and records unanswered, when GitHub refuses the post (criterion 5)", async () => {
    const repo = repoWith(WATCH_SET_LINE);
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });
    const mailboxComments = new FakeMailboxComments();
    mailboxComments.refuse = new Error("HTTP 403: no Issues permission");
    const diff: WriteDiff = {
      ...EMPTY_DIFF,
      stageChanges: [{ node: "P1-N001", from: "executing", to: "done" }],
    };
    await runWatchCheck(store, runtimeOver(repo, mailboxComments), diff);

    const parsed = parseWatchJournal(
      await store.readJournalAt(await store.headSha()),
    );
    expect(parsed.watchFired).toHaveLength(1);
    expect(parsed.watchUnanswered).toEqual([
      expect.objectContaining({ id: "WA-001", reason: "refused" }),
    ]);
  });

  it("skips the post, and records unanswered, once the day's cap is spent (criterion 5)", async () => {
    const alreadyFiredToday = JSON.stringify({
      ts: "2026-12-02T01:00:00Z",
      event: "watch-fired",
      id: "WA-999",
      node: "P1-N001",
      mailbox: "majodali/project-orchestrator#149",
      cause: "x",
    });
    const repo = repoWith([WATCH_SET_LINE, alreadyFiredToday].join("\n"), {
      enabled: true,
      perDayCap: 1,
    });
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });
    const mailboxComments = new FakeMailboxComments();
    const diff: WriteDiff = {
      ...EMPTY_DIFF,
      stageChanges: [{ node: "P1-N001", from: "executing", to: "done" }],
    };
    await runWatchCheck(store, runtimeOver(repo, mailboxComments), diff);

    expect(mailboxComments.calls).toEqual([]);
    const parsed = parseWatchJournal(
      await store.readJournalAt(await store.headSha()),
    );
    expect(parsed.watchFired.map((f) => f.id)).toContain("WA-001");
    expect(parsed.watchUnanswered).toEqual([
      expect.objectContaining({ id: "WA-001", reason: "cap" }),
    ]);
  });

  it("does nothing when the condition does not match (false case) and nothing when the tier is off", async () => {
    const repo = repoWith(WATCH_SET_LINE);
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });
    const mailboxComments = new FakeMailboxComments();
    const unmatchedDiff: WriteDiff = {
      ...EMPTY_DIFF,
      stageChanges: [{ node: "P1-N001", from: "executing", to: "verifying" }],
    };
    await runWatchCheck(
      store,
      runtimeOver(repo, mailboxComments),
      unmatchedDiff,
    );
    expect(mailboxComments.calls).toEqual([]);
    expect(
      parseWatchJournal(await store.readJournalAt(await store.headSha()))
        .watchFired,
    ).toEqual([]);

    const disabledRepo = repoWith(WATCH_SET_LINE, { enabled: false });
    const disabledStore = new StateStore({
      reader: disabledRepo,
      writer: disabledRepo,
      now: () => NOW,
    });
    const matchedDiff: WriteDiff = {
      ...EMPTY_DIFF,
      stageChanges: [{ node: "P1-N001", from: "executing", to: "done" }],
    };
    await runWatchCheck(
      disabledStore,
      runtimeOver(disabledRepo, mailboxComments),
      matchedDiff,
    );
    expect(mailboxComments.calls).toEqual([]);
  });

  it("sweeps a fire past its expiry with no answer into watch-unanswered, expired (criterion 5)", async () => {
    const pastExpirySet = JSON.stringify({
      ...JSON.parse(WATCH_SET_LINE),
      expiresAt: "2026-12-01T23:00:00Z",
    });
    const alreadyFired = JSON.stringify({
      ts: "2026-12-01T22:00:00Z",
      event: "watch-fired",
      id: "WA-001",
      node: "P1-N001",
      mailbox: "majodali/project-orchestrator#149",
      cause: "stage reached done",
    });
    const repo = repoWith([pastExpirySet, alreadyFired].join("\n"));
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });
    const mailboxComments = new FakeMailboxComments();
    await runWatchCheck(store, runtimeOver(repo, mailboxComments), EMPTY_DIFF);

    const parsed = parseWatchJournal(
      await store.readJournalAt(await store.headSha()),
    );
    expect(parsed.watchUnanswered).toEqual([
      expect.objectContaining({ id: "WA-001", reason: "expired" }),
    ]);
  });
});

describe("runPullRequestWatchCheck", () => {
  const prWatchSet = JSON.stringify({
    ...JSON.parse(WATCH_SET_LINE),
    condition: { type: "pull-request" },
  });

  it("fires a node's pull-request watch when its pull request merges", async () => {
    const repo = repoWith(prWatchSet);
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });
    const mailboxComments = new FakeMailboxComments();
    await runPullRequestWatchCheck(
      store,
      runtimeOver(repo, mailboxComments),
      "P1-N001",
      "pull request merged",
    );
    expect(mailboxComments.calls).toEqual([
      { ref: "majodali/project-orchestrator#149", body: "WA-001" },
    ]);
    const parsed = parseWatchJournal(
      await store.readJournalAt(await store.headSha()),
    );
    expect(parsed.watchFired[0]).toMatchObject({
      cause: "pull request merged",
    });
  });

  it("does not fire a pull-request watch on a different node merging", async () => {
    const repo = repoWith(prWatchSet);
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });
    const mailboxComments = new FakeMailboxComments();
    await runPullRequestWatchCheck(
      store,
      runtimeOver(repo, mailboxComments),
      "P1-N999",
      "pull request merged",
    );
    expect(mailboxComments.calls).toEqual([]);
  });
});

describe("runQuietWatchCheck", () => {
  const quietWatchSet = JSON.stringify({
    ...JSON.parse(WATCH_SET_LINE),
    condition: { type: "quiet", minutes: 60 },
  });
  const oldStateWrite = JSON.stringify({
    ts: "2026-12-01T22:00:00Z",
    event: "state-written",
    task: null,
    node: "P1-N001",
    session: null,
    note: "node_update P1-N001: something",
  });
  const recentStateWrite = JSON.stringify({
    ts: "2026-12-01T23:30:00Z",
    event: "state-written",
    task: null,
    node: "P1-N001",
    session: null,
    note: "node_update P1-N001: something else",
  });

  it("fires a quiet watch once its node has gone unwritten long enough (specification criterion 4, D335)", async () => {
    const repo = repoWith([quietWatchSet, oldStateWrite].join("\n"));
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });
    const mailboxComments = new FakeMailboxComments();
    await runQuietWatchCheck(store, runtimeOver(repo, mailboxComments));
    expect(mailboxComments.calls).toEqual([
      { ref: "majodali/project-orchestrator#149", body: "WA-001" },
    ]);
    const parsed = parseWatchJournal(
      await store.readJournalAt(await store.headSha()),
    );
    expect(parsed.watchFired[0]).toMatchObject({
      cause: "quiet for 60 minutes",
    });
  });

  it("does not fire while the node was written inside the stated minutes", async () => {
    const repo = repoWith([quietWatchSet, recentStateWrite].join("\n"));
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });
    const mailboxComments = new FakeMailboxComments();
    await runQuietWatchCheck(store, runtimeOver(repo, mailboxComments));
    expect(mailboxComments.calls).toEqual([]);
  });

  it("is a no-op while the watch tier is off", async () => {
    const repo = repoWith([quietWatchSet, oldStateWrite].join("\n"), {
      enabled: false,
    });
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });
    const mailboxComments = new FakeMailboxComments();
    await runQuietWatchCheck(store, runtimeOver(repo, mailboxComments));
    expect(mailboxComments.calls).toEqual([]);
  });
});
