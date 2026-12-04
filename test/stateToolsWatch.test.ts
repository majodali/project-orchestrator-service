import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../src/httpApp.js";
import { journalPathFor, StateStore } from "../src/model/store.js";
import type { State } from "../src/model/schema.js";
import {
  ensureMerged,
  NotMergeableError,
} from "../src/planRegister/pullRequests.js";
import { parseWatchJournal } from "../src/watch/ledger.js";
import type { MailboxComments } from "../src/wake/mailboxComment.js";
import { sampleState, stateJson } from "./support/states.js";
import {
  FAKE_MCP_TOKEN,
  FakePullRequests,
  FakeRepository,
  SHA_A,
  viewEnv,
} from "./support/view.js";

/**
 * The watch tier wired into the ordinary state tools (P5-N043): the
 * generic diff-based check behind `task_open`, `task_close`,
 * `node_update` and `decision_open`/`decision_close`; the merge- and
 * mailbox-specific guards (criterion 9).
 */

const ORIGINAL_ENV = { ...process.env };
const NOW = new Date("2026-12-02T00:00:00Z");
const MAILBOX = "majodali/project-orchestrator#149";

class FakeMailboxComments implements MailboxComments {
  readonly posted: Array<{ ref: string; body: string }> = [];
  async post(ref: string, body: string) {
    this.posted.push({ ref, body });
    return { id: 1, htmlUrl: `https://github.com/${ref}#issuecomment-1` };
  }
  async checkOpenDraft(): Promise<void> {}
}

function repoWith(state: State): FakeRepository {
  const repo = new FakeRepository();
  repo.heads.set("main", SHA_A);
  repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
  repo.setFile(
    SHA_A,
    "orchestration/orchestrator.json",
    JSON.stringify({ watch: { enabled: true, perDayCap: 10 } }),
  );
  repo.setFile(SHA_A, journalPathFor(NOW), "");
  return repo;
}

function appOver(repo: FakeRepository, mailboxComments: MailboxComments) {
  const store = new StateStore({ reader: repo, writer: repo, now: () => NOW });
  const pullRequests = new FakePullRequests();
  const watchRuntime = {
    settingsReader: repo,
    getMailboxComments: () => mailboxComments,
    now: () => NOW,
  };
  return {
    app: createApp({
      state: { store, now: () => NOW, pullRequests, watch: watchRuntime },
      watch: { store, runtime: watchRuntime, now: () => NOW },
    }),
    store,
    pullRequests,
  };
}

/** A test's bare `task_open` stands for a session claiming directly,
 * with no fired event behind it: it must name the way (P5-N010,
 * criterion 2), and the tests here are not testing which. */
function withTaken(
  name: string,
  args: Record<string, unknown>,
): Record<string, unknown> {
  if (name !== "task_open" || "taken" in args) return args;
  return { ...args, taken: "assistant" };
}

async function call(
  app: ReturnType<typeof createApp>,
  name: string,
  args: Record<string, unknown>,
) {
  const res = await app.request("/mcp/majodali/project-orchestrator", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: `Bearer ${FAKE_MCP_TOKEN}`,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: withTaken(name, args) },
    }),
  });
  const body = (await res.json()) as {
    result: {
      isError?: boolean;
      structuredContent?: Record<string, unknown>;
      content: Array<{ text: string }>;
    };
  };
  return body.result;
}

/** `expect(result.isError).toBeUndefined()`, with the tool's own error
 * text as the assertion message when it is not — so a failure here
 * names what the tool refused rather than just `true`. */
function expectOk(result: {
  isError?: boolean;
  content: Array<{ text: string }>;
}): void {
  expect(result.isError, result.content[0]?.text).toBeUndefined();
}

function watchSetLine(over: Partial<Record<string, unknown>>): string {
  return JSON.stringify({
    ts: "2026-12-01T00:00:00Z",
    event: "watch-set",
    id: "WA-001",
    node: "P1-N006",
    condition: { type: "stage", stages: ["executing"] },
    session: "session_abcdefghij123456",
    sessionBody: "abcdefghij123456",
    mailbox: MAILBOX,
    reason: "notify",
    expiresAt: "2026-12-03T00:00:00Z",
    repeating: false,
    ...over,
  });
}

beforeEach(() => viewEnv());
afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

describe("the watch check behind the ordinary state tools", () => {
  it("fires a stage watch when task_open moves the node (P1-N006: specified -> executing)", async () => {
    const repo = repoWith(sampleState());
    repo.setFile(SHA_A, journalPathFor(NOW), watchSetLine({}) + "\n");
    const { app, store } = appOver(repo, new FakeMailboxComments());

    const result = await call(app, "task_open", {
      nodeId: "P1-N006",
      step: "execute",
      session: "session_implementer",
    });
    expectOk(result);

    const journal = await store.readJournalAt(await store.headSha());
    const parsed = parseWatchJournal(journal);
    expect(parsed.watchFired).toEqual([
      expect.objectContaining({
        id: "WA-001",
        node: "P1-N006",
        cause: "stage reached executing",
      }),
    ]);
  });

  it("task_open's answer for a node carrying three live watches is byte-identical to the same answer with none, once the write's own fresh commit sha is set aside (criterion 7)", async () => {
    const watchesRepo = repoWith(sampleState());
    watchesRepo.setFile(
      SHA_A,
      journalPathFor(NOW),
      [
        watchSetLine({ id: "WA-001", condition: { type: "decision" } }),
        watchSetLine({
          id: "WA-002",
          condition: { type: "task", status: "blocked" },
        }),
        watchSetLine({
          id: "WA-003",
          condition: { type: "task", status: "needs-judgment" },
        }),
      ].join("\n") + "\n",
    );
    const { app: appWithWatches } = appOver(
      watchesRepo,
      new FakeMailboxComments(),
    );
    const withWatches = await call(appWithWatches, "task_open", {
      nodeId: "P1-N006",
      step: "execute",
      session: "session_implementer",
    });
    expectOk(withWatches);

    const bareRepo = repoWith(sampleState());
    const { app: appBare } = appOver(bareRepo, new FakeMailboxComments());
    const withoutWatches = await call(appBare, "task_open", {
      nodeId: "P1-N006",
      step: "execute",
      session: "session_implementer",
    });
    expectOk(withoutWatches);

    // The two answers differ only in the write's own fresh commit sha
    // (the journal each commits onto differs by the three watch-set
    // lines, so the new commit hashes differently) — never in the
    // node's record or the claim's envelope, which the watch tier does
    // not touch. Redacting each answer's own sha before comparing
    // proves that: the live watches add not one byte elsewhere.
    const shaOf = (result: { structuredContent?: Record<string, unknown> }) =>
      result.structuredContent!.sha as string;
    const redact = (text: string, sha: string): string =>
      text.split(sha).join("<SHA>");
    expect(redact(withWatches.content[0]!.text, shaOf(withWatches))).toBe(
      redact(withoutWatches.content[0]!.text, shaOf(withoutWatches)),
    );
  });

  it("fires a decision watch when decision_open opens a decision on the node", async () => {
    const repo = repoWith(sampleState());
    repo.setFile(
      SHA_A,
      journalPathFor(NOW),
      watchSetLine({
        node: "P1-N006",
        condition: { type: "decision" },
      }) + "\n",
    );
    const { app, store } = appOver(repo, new FakeMailboxComments());

    const result = await call(app, "decision_open", {
      nodeId: "P1-N006",
      question: "What now?",
      default: "wait",
      ownerInstruction: "the owner dictated this change",
    });
    expectOk(result);

    const journal = await store.readJournalAt(await store.headSha());
    expect(parseWatchJournal(journal).watchFired).toEqual([
      expect.objectContaining({ id: "WA-001", cause: "decision opened" }),
    ]);
  });

  it("fires a pull-request watch when node_update's done move merges the node's pull request", async () => {
    const state = sampleState();
    // Give P1-N004 a closed execute task carrying a mergeable pull
    // request, so node_update's own `done` move has something of
    // this node's to merge.
    const t002 = state.tasks.find((t) => t.id === "T002")!;
    t002.status = "closed";
    t002.closed = "2026-12-01T00:00:00Z";
    t002.pr = "majodali/project-orchestrator-service#30";
    const repo = repoWith(state);
    repo.setFile(
      SHA_A,
      journalPathFor(NOW),
      watchSetLine({
        node: "P1-N004",
        condition: { type: "pull-request" },
      }) + "\n",
    );
    const { app, store, pullRequests } = appOver(
      repo,
      new FakeMailboxComments(),
    );
    pullRequests.set("majodali/project-orchestrator-service#30", {
      open: true,
      merged: false,
      draft: false,
      mergeableState: "clean",
    });

    const result = await call(app, "node_update", {
      nodeId: "P1-N004",
      stage: "done",
      reason: "accepted",
      ownerInstruction: "the owner dictated this change",
    });
    expectOk(result);

    const journal = await store.readJournalAt(await store.headSha());
    const parsed = parseWatchJournal(journal);
    expect(
      parsed.watchFired.some(
        (f) => f.id === "WA-001" && f.cause === "pull request merged",
      ),
    ).toBe(true);
  });

  it("refuses task_close's pr when it names a registered mailbox (criterion 9)", async () => {
    const repo = repoWith(sampleState());
    repo.setFile(
      SHA_A,
      journalPathFor(NOW),
      JSON.stringify({
        ts: "2026-12-01T00:00:00Z",
        event: "mailbox-registered",
        sessionBody: "abcdefghij123456",
        mailbox: MAILBOX,
      }) + "\n",
    );
    const { app } = appOver(repo, new FakeMailboxComments());

    const result = await call(app, "task_close", {
      taskId: "T002",
      status: "closed",
      summary: "done",
      pr: MAILBOX,
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("registered mailbox");
  });
});

describe("ensureMerged refuses a mailbox (always a draft) (criterion 9)", () => {
  it("names it, since a mailbox is always a draft pull request", async () => {
    const pullRequests = new FakePullRequests();
    pullRequests.set(MAILBOX, {
      open: true,
      merged: false,
      draft: true,
      mergeableState: "draft",
    });
    await expect(ensureMerged(() => pullRequests, [MAILBOX])).rejects.toThrow(
      NotMergeableError,
    );
    await expect(ensureMerged(() => pullRequests, [MAILBOX])).rejects.toThrow(
      MAILBOX,
    );
  });
});
