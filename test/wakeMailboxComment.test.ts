import { describe, expect, it, vi } from "vitest";

import {
  GithubAppMailboxComments,
  MailboxCommentError,
  NotAMailboxError,
} from "../src/wake/mailboxComment.js";

/**
 * Posting a comment on a mailbox pull request through the installed
 * App (P5-N043, criterion 1).
 */

const MAILBOX = "majodali/project-orchestrator#149";

describe("GithubAppMailboxComments", () => {
  it("posts a comment on an open, draft pull request", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      const path = new URL(String(input)).pathname;
      if (path === "/repos/majodali/project-orchestrator/pulls/149") {
        return Response.json({ state: "open", draft: true });
      }
      if (path === "/repos/majodali/project-orchestrator/issues/149/comments") {
        expect(JSON.parse(String(init?.body))).toEqual({ body: "WA-PROBE" });
        return Response.json({
          id: 42,
          html_url:
            "https://github.com/majodali/project-orchestrator/pull/149#issuecomment-42",
        });
      }
      throw new Error(`unexpected request: ${path}`);
    });
    const client = new GithubAppMailboxComments(
      async () => "fake-token",
      fetchImpl,
    );
    const posted = await client.post(MAILBOX, "WA-PROBE");
    expect(posted).toEqual({
      id: 42,
      htmlUrl:
        "https://github.com/majodali/project-orchestrator/pull/149#issuecomment-42",
    });
  });

  it("refuses a pull request that is not open", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      Response.json({ state: "closed", draft: true }),
    );
    const client = new GithubAppMailboxComments(
      async () => "fake-token",
      fetchImpl,
    );
    await expect(client.post(MAILBOX, "WA-PROBE")).rejects.toThrow(
      NotAMailboxError,
    );
  });

  it("refuses a pull request that is not a draft", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      Response.json({ state: "open", draft: false }),
    );
    const client = new GithubAppMailboxComments(
      async () => "fake-token",
      fetchImpl,
    );
    await expect(client.post(MAILBOX, "WA-PROBE")).rejects.toThrow(
      "it is not a draft",
    );
  });

  it("surfaces a refused comment as MailboxCommentError, naming the status", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const path = new URL(String(input)).pathname;
      if (path === "/repos/majodali/project-orchestrator/pulls/149") {
        return Response.json({ state: "open", draft: true });
      }
      return new Response("no Issues permission", { status: 403 });
    });
    const client = new GithubAppMailboxComments(
      async () => "fake-token",
      fetchImpl,
    );
    const err = await client.post(MAILBOX, "WA-PROBE").catch((e) => e);
    expect(err).toBeInstanceOf(MailboxCommentError);
    expect((err as MailboxCommentError).status).toBe(403);
    expect((err as MailboxCommentError).message).toContain("Issues");
  });

  it("rejects a mailbox that is not owner/repo#number", async () => {
    const client = new GithubAppMailboxComments(async () => "fake-token");
    await expect(client.post("not-a-ref", "WA-PROBE")).rejects.toThrow(
      MailboxCommentError,
    );
  });
});
