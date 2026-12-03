import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../src/httpApp.js";
import { journalPathFor, StateStore } from "../src/model/store.js";
import { parseWatchJournal } from "../src/watch/ledger.js";
import type { MailboxComments } from "../src/wake/mailboxComment.js";
import { NotAMailboxError } from "../src/wake/mailboxComment.js";
import { node, sampleState, stateJson, task } from "./support/states.js";
import {
  FAKE_MCP_TOKEN,
  FakeRepository,
  SHA_A,
  viewEnv,
} from "./support/view.js";

/**
 * The three watch tools (P5-N043, "The three tools"; criteria 2, 3, 7,
 * 8 and the `watch.enabled` half of 14).
 */

const ORIGINAL_ENV = { ...process.env };
const NOW = new Date("2026-12-02T00:00:00Z");
const MAILBOX = "majodali/project-orchestrator#149";
const SESSION_A = "session_abcdefghij123456";
const SESSION_B = "session_zzzzzzzzzz999999";

class FakeMailboxComments implements MailboxComments {
  readonly posted: Array<{ ref: string; body: string }> = [];
  open = true;
  draft = true;

  async post(ref: string, body: string) {
    await this.checkOpenDraft(ref);
    this.posted.push({ ref, body });
    return { id: 1, htmlUrl: `https://github.com/${ref}#issuecomment-1` };
  }

  async checkOpenDraft(ref: string): Promise<void> {
    if (!this.open) throw new NotAMailboxError(ref, "it is not open");
    if (!this.draft) throw new NotAMailboxError(ref, "it is not a draft");
  }
}

function repoWith(watchEnabled: boolean): FakeRepository {
  const repo = new FakeRepository();
  repo.heads.set("main", SHA_A);
  const state = sampleState();
  state.nodes.push(
    node({ id: "P9-N001", title: "A node", stage: "executing" }),
  );
  state.tasks.push(
    task({
      id: "T900",
      node: "P9-N001",
      status: "closed",
      pr: "majodali/project-orchestrator#999",
    }),
  );
  repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
  repo.setFile(
    SHA_A,
    "orchestration/orchestrator.json",
    JSON.stringify({ watch: { enabled: watchEnabled, perDayCap: 10 } }),
  );
  repo.setFile(SHA_A, journalPathFor(NOW), "");
  return repo;
}

function appOver(repo: FakeRepository, mailboxComments: MailboxComments) {
  const store = new StateStore({ reader: repo, writer: repo, now: () => NOW });
  const runtime = {
    settingsReader: repo,
    getMailboxComments: () => mailboxComments,
    now: () => NOW,
  };
  return createApp({
    state: { store, now: () => NOW },
    watch: { store, runtime, now: () => NOW },
  });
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
      params: { name, arguments: args },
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

beforeEach(() => viewEnv());
afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

describe("watch_set", () => {
  it("registers the mailbox on the first call and records the watch (criterion 3)", async () => {
    const repo = repoWith(true);
    const app = appOver(repo, new FakeMailboxComments());
    const result = await call(app, "watch_set", {
      node: "P9-N001",
      condition: { type: "stage", stages: ["done"] },
      reason: "tell me when done",
      expiresAt: "2026-12-02T12:00:00Z",
      mailbox: MAILBOX,
      session: SESSION_A,
    });
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toMatchObject({
      id: "WA-001",
      mailbox: MAILBOX,
    });

    const sha = (await repo.resolveRef("main")).sha;
    const journal = await new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    }).readJournalAt(sha);
    const parsed = parseWatchJournal(journal);
    expect(parsed.mailboxRegistered).toHaveLength(1);
    expect(parsed.watchSet).toHaveLength(1);
  });

  it("reuses the registered mailbox when a later call omits it (criterion 3)", async () => {
    const repo = repoWith(true);
    const app = appOver(repo, new FakeMailboxComments());
    await call(app, "watch_set", {
      node: "P9-N001",
      condition: { type: "decision" },
      reason: "first",
      expiresAt: "2026-12-02T12:00:00Z",
      mailbox: MAILBOX,
      session: SESSION_A,
    });
    const second = await call(app, "watch_set", {
      node: "P9-N001",
      condition: { type: "task" },
      reason: "second",
      expiresAt: "2026-12-02T12:00:00Z",
      session: SESSION_A,
    });
    expect(second.isError).toBeUndefined();
    expect(second.structuredContent).toMatchObject({
      id: "WA-002",
      mailbox: MAILBOX,
    });

    const sha = (await repo.resolveRef("main")).sha;
    const journal = await new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    }).readJournalAt(sha);
    expect(parseWatchJournal(journal).mailboxRegistered).toHaveLength(1);
  });

  it("replaces the registration, both lines standing, when a later call names a different mailbox (criterion 3)", async () => {
    const repo = repoWith(true);
    const app = appOver(repo, new FakeMailboxComments());
    await call(app, "watch_set", {
      node: "P9-N001",
      condition: { type: "decision" },
      reason: "first",
      expiresAt: "2026-12-02T12:00:00Z",
      mailbox: MAILBOX,
      session: SESSION_A,
    });
    await call(app, "watch_set", {
      node: "P9-N001",
      condition: { type: "task" },
      reason: "second",
      expiresAt: "2026-12-02T12:00:00Z",
      mailbox: "majodali/project-orchestrator#200",
      session: SESSION_A,
    });
    const sha = (await repo.resolveRef("main")).sha;
    const journal = await new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    }).readJournalAt(sha);
    const registered = parseWatchJournal(journal).mailboxRegistered;
    expect(registered).toHaveLength(2);
    expect(registered.map((r) => r.mailbox)).toEqual([
      MAILBOX,
      "majodali/project-orchestrator#200",
    ]);
  });

  it("refuses when the caller has no registered mailbox and names none (criterion 2)", async () => {
    const repo = repoWith(true);
    const app = appOver(repo, new FakeMailboxComments());
    const result = await call(app, "watch_set", {
      node: "P9-N001",
      condition: { type: "decision" },
      reason: "x",
      expiresAt: "2026-12-02T12:00:00Z",
      session: SESSION_A,
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("no mailbox is registered");
  });

  it("refuses a named pull request that is not open or not a draft (criterion 2)", async () => {
    const repo = repoWith(true);
    const mailboxComments = new FakeMailboxComments();
    mailboxComments.draft = false;
    const app = appOver(repo, mailboxComments);
    const result = await call(app, "watch_set", {
      node: "P9-N001",
      condition: { type: "decision" },
      reason: "x",
      expiresAt: "2026-12-02T12:00:00Z",
      mailbox: MAILBOX,
      session: SESSION_A,
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("it is not a draft");
  });

  it("refuses a named pull request that is a node's own pull request (criterion 2)", async () => {
    const repo = repoWith(true);
    const app = appOver(repo, new FakeMailboxComments());
    const result = await call(app, "watch_set", {
      node: "P9-N001",
      condition: { type: "decision" },
      reason: "x",
      expiresAt: "2026-12-02T12:00:00Z",
      mailbox: "majodali/project-orchestrator#999",
      session: SESSION_A,
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("is a node's own pull request");
  });

  it("refuses when the watch tier is off (criterion 2, 14)", async () => {
    const repo = repoWith(false);
    const app = appOver(repo, new FakeMailboxComments());
    const result = await call(app, "watch_set", {
      node: "P9-N001",
      condition: { type: "decision" },
      reason: "x",
      expiresAt: "2026-12-02T12:00:00Z",
      mailbox: MAILBOX,
      session: SESSION_A,
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("watch.enabled is false");
  });

  it("refuses an expiry beyond the 24-hour lifetime (criterion 2)", async () => {
    const repo = repoWith(true);
    const app = appOver(repo, new FakeMailboxComments());
    const result = await call(app, "watch_set", {
      node: "P9-N001",
      condition: { type: "decision" },
      reason: "x",
      expiresAt: "2026-12-04T00:00:01Z",
      mailbox: MAILBOX,
      session: SESSION_A,
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("24");
  });
});

describe("watch_list", () => {
  it("answers the caller's own live watches and recently fired ones", async () => {
    const repo = repoWith(true);
    const app = appOver(repo, new FakeMailboxComments());
    await call(app, "watch_set", {
      node: "P9-N001",
      condition: { type: "stage", stages: ["done"] },
      reason: "tell me",
      expiresAt: "2026-12-02T12:00:00Z",
      mailbox: MAILBOX,
      session: SESSION_A,
    });
    const result = await call(app, "watch_list", { session: SESSION_A });
    expect(result.isError).toBeUndefined();
    const live = result.structuredContent?.live as unknown[];
    expect(live).toHaveLength(1);
  });

  it("answers nothing for a session matching no watch", async () => {
    const repo = repoWith(true);
    const app = appOver(repo, new FakeMailboxComments());
    await call(app, "watch_set", {
      node: "P9-N001",
      condition: { type: "stage", stages: ["done"] },
      reason: "tell me",
      expiresAt: "2026-12-02T12:00:00Z",
      mailbox: MAILBOX,
      session: SESSION_A,
    });
    const result = await call(app, "watch_list", { session: SESSION_B });
    expect(result.structuredContent).toEqual({ live: [], fired: [] });
  });
});

describe("watch_cancel", () => {
  it("cancels the caller's own live watch", async () => {
    const repo = repoWith(true);
    const app = appOver(repo, new FakeMailboxComments());
    const set = await call(app, "watch_set", {
      node: "P9-N001",
      condition: { type: "stage", stages: ["done"] },
      reason: "tell me",
      expiresAt: "2026-12-02T12:00:00Z",
      mailbox: MAILBOX,
      session: SESSION_A,
    });
    const id = (set.structuredContent as { id: string }).id;
    const result = await call(app, "watch_cancel", { id, session: SESSION_A });
    expect(result.isError).toBeUndefined();
    const after = await call(app, "watch_list", { session: SESSION_A });
    expect(after.structuredContent?.live).toEqual([]);
  });

  it("refuses to cancel another session's watch, naming it", async () => {
    const repo = repoWith(true);
    const app = appOver(repo, new FakeMailboxComments());
    const set = await call(app, "watch_set", {
      node: "P9-N001",
      condition: { type: "stage", stages: ["done"] },
      reason: "tell me",
      expiresAt: "2026-12-02T12:00:00Z",
      mailbox: MAILBOX,
      session: SESSION_A,
    });
    const id = (set.structuredContent as { id: string }).id;
    const result = await call(app, "watch_cancel", { id, session: SESSION_B });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain(id);
  });
});

describe("watch_check_quiet", () => {
  function quietWatchSetLine(): string {
    return JSON.stringify({
      ts: "2026-12-01T00:00:00Z",
      event: "watch-set",
      id: "WA-001",
      node: "P9-N001",
      condition: { type: "quiet", minutes: 60 },
      session: SESSION_A,
      sessionBody: "abcdefghij123456",
      mailbox: MAILBOX,
      reason: "tell me when quiet",
      expiresAt: "2026-12-02T23:00:00Z",
      repeating: false,
    });
  }

  it("fires a quiet watch once its node has gone unwritten long enough (specification criterion 4, D335)", async () => {
    const repo = repoWith(true);
    repo.setFile(SHA_A, journalPathFor(NOW), quietWatchSetLine() + "\n");
    const mailboxComments = new FakeMailboxComments();
    const app = appOver(repo, mailboxComments);

    const result = await call(app, "watch_check_quiet", {});
    expect(result.isError).toBeUndefined();
    expect(mailboxComments.posted).toEqual([{ ref: MAILBOX, body: "WA-001" }]);
  });

  it("is a no-op while the watch tier is off", async () => {
    const repo = repoWith(false);
    repo.setFile(SHA_A, journalPathFor(NOW), quietWatchSetLine() + "\n");
    const mailboxComments = new FakeMailboxComments();
    const app = appOver(repo, mailboxComments);

    const result = await call(app, "watch_check_quiet", {});
    expect(result.isError).toBeUndefined();
    expect(mailboxComments.posted).toEqual([]);
  });
});
