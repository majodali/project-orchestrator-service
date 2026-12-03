import { describe, expect, it } from "vitest";

import { StateStore } from "../src/model/store.js";
import type { MailboxComments } from "../src/wake/mailboxComment.js";
import { NotAMailboxError } from "../src/wake/mailboxComment.js";
import {
  DISCUSS_REPEAT_MINUTES,
  discussDecision,
  lastDiscussedAt,
  parseDecisionDiscussed,
} from "../src/wake/decisionDiscuss.js";
import { FakeRepository, SHA_A } from "./support/view.js";

/**
 * "Discuss with the assistant" (P5-N051, criteria 3 and 4): posts one
 * wake comment naming the decision, with no mailbox and the repeat
 * guard refusing in words rather than posting, and the call recorded
 * in the journal only once it actually lands.
 */

const NOW = new Date("2026-12-03T12:00:00Z");
const MAILBOX = "majodali/project-orchestrator#149";

class FakeMailboxComments implements MailboxComments {
  readonly calls: Array<{ ref: string; body: string }> = [];
  refuse: Error | undefined;

  async post(ref: string, body: string) {
    this.calls.push({ ref, body });
    if (this.refuse) throw this.refuse;
    return { id: 1, htmlUrl: `https://github.com/${ref}#issuecomment-1` };
  }

  async checkOpenDraft(): Promise<void> {}
}

function storeWith(journalText = ""): {
  store: StateStore;
  repo: FakeRepository;
} {
  const repo = new FakeRepository();
  repo.heads.set("main", SHA_A);
  repo.setFile(SHA_A, "orchestration/journal/2026-12.jsonl", journalText);
  const store = new StateStore({ reader: repo, writer: repo, now: () => NOW });
  return { store, repo };
}

describe("parseDecisionDiscussed and lastDiscussedAt", () => {
  it("reads only decision-discussed lines, the latest per decision", () => {
    const text = [
      '{"ts":"2026-12-03T11:50:00Z","event":"decision-discussed","decisionId":"D001"}',
      '{"ts":"2026-12-03T11:55:00Z","event":"decision-discussed","decisionId":"D001"}',
      '{"ts":"2026-12-03T11:50:00Z","event":"decision-discussed","decisionId":"D002"}',
      '{"ts":"2026-12-03T11:50:00Z","event":"state-written","note":"x"}',
      "not json",
      "",
    ].join("\n");
    const lines = parseDecisionDiscussed(text);
    expect(lines).toHaveLength(3);
    expect(lastDiscussedAt(lines, "D001")).toBe("2026-12-03T11:55:00Z");
    expect(lastDiscussedAt(lines, "D002")).toBe("2026-12-03T11:50:00Z");
    expect(lastDiscussedAt(lines, "D003")).toBeNull();
  });
});

describe("discussDecision", () => {
  it("posts the decision's identifier, nothing else, and records the call", async () => {
    const { store, repo } = storeWith("");
    const mailboxComments = new FakeMailboxComments();
    const result = await discussDecision(
      store,
      () => mailboxComments,
      "D001",
      MAILBOX,
      "",
      NOW,
    );
    expect(result).toEqual({ posted: true, message: `Posted on ${MAILBOX}.` });
    expect(mailboxComments.calls).toEqual([{ ref: MAILBOX, body: "D001" }]);
    const journal = repo.files
      .get(repo.heads.get("main")!)
      ?.get("orchestration/journal/2026-12.jsonl");
    expect(journal).toContain('"event":"decision-discussed"');
    expect(journal).toContain('"decisionId":"D001"');
  });

  it("says so, and posts nothing, when no mailbox is registered", async () => {
    const { store } = storeWith("");
    const mailboxComments = new FakeMailboxComments();
    const result = await discussDecision(
      store,
      () => mailboxComments,
      "D001",
      null,
      "",
      NOW,
    );
    expect(result.posted).toBe(false);
    expect(result.message).toContain("No mailbox is registered");
    expect(mailboxComments.calls).toEqual([]);
  });

  it("says a call is already made within the repeat window, and posts nothing", async () => {
    const { store } = storeWith("");
    const mailboxComments = new FakeMailboxComments();
    const already = new Date(
      NOW.getTime() - (DISCUSS_REPEAT_MINUTES - 1) * 60_000,
    ).toISOString();
    const journalText = JSON.stringify({
      ts: already,
      event: "decision-discussed",
      decisionId: "D001",
    });
    const result = await discussDecision(
      store,
      () => mailboxComments,
      "D001",
      MAILBOX,
      journalText,
      NOW,
    );
    expect(result.posted).toBe(false);
    expect(result.message).toContain("already made");
    expect(mailboxComments.calls).toEqual([]);
  });

  it("posts again once the repeat window has passed", async () => {
    const { store } = storeWith("");
    const mailboxComments = new FakeMailboxComments();
    const before = new Date(
      NOW.getTime() - (DISCUSS_REPEAT_MINUTES + 1) * 60_000,
    ).toISOString();
    const journalText = JSON.stringify({
      ts: before,
      event: "decision-discussed",
      decisionId: "D001",
    });
    const result = await discussDecision(
      store,
      () => mailboxComments,
      "D001",
      MAILBOX,
      journalText,
      NOW,
    );
    expect(result.posted).toBe(true);
    expect(mailboxComments.calls).toHaveLength(1);
  });

  it("names a failed post, and records no call", async () => {
    const { store, repo } = storeWith("");
    const mailboxComments = new FakeMailboxComments();
    mailboxComments.refuse = new NotAMailboxError(MAILBOX, "it is not a draft");
    const result = await discussDecision(
      store,
      () => mailboxComments,
      "D001",
      MAILBOX,
      "",
      NOW,
    );
    expect(result.posted).toBe(false);
    expect(result.message).toContain("it is not a draft");
    expect(repo.commits).toEqual([]);
  });

  it("the repeat guard does not block a different decision", async () => {
    const { store } = storeWith("");
    const mailboxComments = new FakeMailboxComments();
    const journalText = JSON.stringify({
      ts: NOW.toISOString(),
      event: "decision-discussed",
      decisionId: "D001",
    });
    const result = await discussDecision(
      store,
      () => mailboxComments,
      "D002",
      MAILBOX,
      journalText,
      NOW,
    );
    expect(result.posted).toBe(true);
  });
});
