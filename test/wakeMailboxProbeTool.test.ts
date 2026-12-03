import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../src/httpApp.js";
import type { MailboxComments } from "../src/wake/mailboxComment.js";
import { NotAMailboxError } from "../src/wake/mailboxComment.js";
import { FAKE_MCP_TOKEN, viewEnv } from "./support/view.js";

/**
 * `wake_mailbox_probe` (P5-N043, criterion 1): the one call a session
 * can make to post the evidence-gathering comment. No state store is
 * exercised here — this tool writes nothing to the plan.
 */

const ORIGINAL_ENV = { ...process.env };

class FakeMailboxComments implements MailboxComments {
  readonly calls: Array<{ ref: string; body: string }> = [];
  refuse: Error | undefined;

  async post(ref: string, body: string) {
    this.calls.push({ ref, body });
    if (this.refuse) throw this.refuse;
    return { id: 42, htmlUrl: `https://github.com/${ref}#issuecomment-42` };
  }
}

function appOver(mailboxComments: MailboxComments) {
  return createApp({ wake: { mailboxComments } });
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
  expect(res.status).toBe(200);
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

describe("wake_mailbox_probe", () => {
  it("posts the given body to the given mailbox and answers the comment", async () => {
    const mailboxComments = new FakeMailboxComments();
    const app = appOver(mailboxComments);
    const result = await call(app, "wake_mailbox_probe", {
      mailbox: "majodali/project-orchestrator#149",
      body: "WA-PROBE",
    });
    expect(result.isError).toBeUndefined();
    expect(mailboxComments.calls).toEqual([
      { ref: "majodali/project-orchestrator#149", body: "WA-PROBE" },
    ]);
    expect(result.structuredContent).toEqual({
      posted: true,
      mailbox: "majodali/project-orchestrator#149",
      commentId: 42,
      commentUrl:
        "https://github.com/majodali/project-orchestrator#149#issuecomment-42",
      body: "WA-PROBE",
    });
  });

  it("answers a tool error, not a thrown exception, for a pull request that is not a mailbox", async () => {
    const mailboxComments = new FakeMailboxComments();
    mailboxComments.refuse = new NotAMailboxError(
      "majodali/project-orchestrator#1",
      "it is not a draft",
    );
    const app = appOver(mailboxComments);
    const result = await call(app, "wake_mailbox_probe", {
      mailbox: "majodali/project-orchestrator#1",
      body: "WA-PROBE",
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("it is not a draft");
  });

  it("rejects a mailbox argument that is not owner/repo#number before any call", async () => {
    const mailboxComments = new FakeMailboxComments();
    const app = appOver(mailboxComments);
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
        params: {
          name: "wake_mailbox_probe",
          arguments: { mailbox: "not-a-ref", body: "WA-PROBE" },
        },
      }),
    });
    const body = (await res.json()) as {
      error?: unknown;
      result?: { isError?: boolean };
    };
    expect(body.error !== undefined || body.result?.isError === true).toBe(
      true,
    );
    expect(mailboxComments.calls).toEqual([]);
  });
});
