import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../src/httpApp.js";
import { journalPathFor, StateStore } from "../src/model/store.js";
import type { MailboxComments } from "../src/wake/mailboxComment.js";
import { sampleState, stateJson } from "./support/states.js";
import {
  FakeRepository,
  NOW,
  OWNER,
  REPO,
  SHA_A,
  validCookie,
  viewEnv,
} from "./support/view.js";

/**
 * "Discuss with the assistant" (node P5-N051, criteria 3 and 4): `POST
 * /view/<owner>/<repo>/decision/<id>/discuss` posts one wake comment
 * naming the decision, never a write of orchestration/state.json.
 */

const ORIGINAL_ENV = { ...process.env };
beforeEach(() => viewEnv());
afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

const MAILBOX = "majodali/project-orchestrator#149";

class FakeMailboxComments implements MailboxComments {
  readonly calls: Array<{ ref: string; body: string }> = [];

  async post(ref: string, body: string) {
    this.calls.push({ ref, body });
    return { id: 1, htmlUrl: `https://github.com/${ref}#issuecomment-1` };
  }

  async checkOpenDraft(): Promise<void> {}
}

function repoWithMailbox(registered: boolean): FakeRepository {
  const repo = new FakeRepository();
  repo.heads.set("main", SHA_A);
  repo.setFile(SHA_A, "orchestration/state.json", stateJson(sampleState()));
  const journal = registered
    ? JSON.stringify({
        ts: "2026-10-30T10:00:00Z",
        event: "mailbox-registered",
        sessionBody: "abc123def456gh",
        mailbox: MAILBOX,
      })
    : "";
  repo.setFile(SHA_A, journalPathFor(NOW), journal);
  return repo;
}

function appOver(repo: FakeRepository, mailboxComments: MailboxComments) {
  const store = new StateStore({ reader: repo, writer: repo, now: () => NOW });
  return createApp({
    view: {
      reader: repo,
      store,
      now: () => NOW,
      mailboxComments: () => mailboxComments,
    },
  });
}

async function post(
  app: ReturnType<typeof createApp>,
  path: string,
): Promise<{ res: Response; discuss: { posted: boolean; message: string } }> {
  const res = await app.request(path, {
    method: "POST",
    headers: { Cookie: validCookie() },
  });
  const data = (await res.json()) as {
    discuss: { posted: boolean; message: string };
  };
  return { res, discuss: data.discuss };
}

function discussPath(id: string): string {
  return `/view/${OWNER}/${REPO}/decision/${id}/discuss`;
}

describe("POST /view/<owner>/<repo>/decision/<id>/discuss", () => {
  it("posts the decision's identifier to the registered mailbox, and records the call", async () => {
    const repo = repoWithMailbox(true);
    const mailboxComments = new FakeMailboxComments();
    const { res, discuss } = await post(
      appOver(repo, mailboxComments),
      discussPath("D001"),
    );
    expect(res.status).toBe(200);
    expect(discuss.posted).toBe(true);
    expect(mailboxComments.calls).toEqual([{ ref: MAILBOX, body: "D001" }]);
    // Never a write of orchestration/state.json: the decision stays
    // open, and only the journal file was committed.
    const [commit] = repo.commits;
    expect(commit!.files.has("orchestration/state.json")).toBe(false);
    expect([...commit!.files.keys()]).toEqual([journalPathFor(NOW)]);
  });

  it("says no mailbox is registered, and posts nothing", async () => {
    const repo = repoWithMailbox(false);
    const mailboxComments = new FakeMailboxComments();
    const { discuss } = await post(
      appOver(repo, mailboxComments),
      discussPath("D001"),
    );
    expect(discuss.posted).toBe(false);
    expect(discuss.message).toContain("No mailbox is registered");
    expect(mailboxComments.calls).toEqual([]);
    expect(repo.commits).toEqual([]);
  });

  it("says a call is already made within ten minutes, and posts nothing", async () => {
    const repo = repoWithMailbox(true);
    const mailboxComments = new FakeMailboxComments();
    const app = appOver(repo, mailboxComments);
    const first = await post(app, discussPath("D001"));
    expect(first.discuss.posted).toBe(true);
    const second = await post(app, discussPath("D001"));
    expect(second.discuss.posted).toBe(false);
    expect(second.discuss.message).toContain("already made");
    expect(mailboxComments.calls).toHaveLength(1);
  });

  it("names a decision the state file does not carry", async () => {
    const repo = repoWithMailbox(true);
    const { discuss } = await post(
      appOver(repo, new FakeMailboxComments()),
      discussPath("D999"),
    );
    expect(discuss.posted).toBe(false);
    expect(discuss.message).toContain("No decision D999");
  });

  it("refuses an already-closed decision, naming it", async () => {
    const repo = repoWithMailbox(true);
    const { discuss } = await post(
      appOver(repo, new FakeMailboxComments()),
      // RU-001 in sampleState() is already closed.
      discussPath("RU-001"),
    );
    expect(discuss.posted).toBe(false);
    expect(discuss.message).toContain("already closed");
  });

  it("accepts only POST", async () => {
    const app = appOver(repoWithMailbox(true), new FakeMailboxComments());
    const res = await app.request(discussPath("D001"), {
      headers: { Cookie: validCookie() },
    });
    expect(res.status).toBe(405);
  });
});
