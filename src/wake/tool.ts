/**
 * `wake_mailbox_probe` (P5-N043, criterion 1): the one call a session
 * can make to gather criterion 1's evidence — that a comment the
 * service's own GitHub App posts on a mailbox pull request is relayed
 * to the session subscribed to it. Posts exactly one comment, whose
 * body is whatever the caller passes, and answers what GitHub
 * accepted; it writes nothing to orchestration/state.json or the
 * journal, so calling it costs nothing a node's record carries. The
 * record of what the evidence showed is the node's own note, written
 * once the call's answer and the woken session's observation are both
 * in hand (docs/plans/p5-n033-watches-and-triager.md, P5-N043's note).
 *
 * Not gated by `watch.enabled` (D336 gates the watch tier's own
 * autonomous posting, not this one call a session makes on request)
 * and not bounded by `watch.perDayCap`, which has no watch yet to
 * count against: the decision that called for it (D369, D371) is
 * itself the authorization, and one comment on a draft pull request
 * that is never merged can harm nothing.
 */

import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import {
  MailboxCommentError,
  NotAMailboxError,
  type MailboxComments,
} from "./mailboxComment.js";
import { getDefaultMailboxComments } from "./default.js";

const MAILBOX_REF = /^([\w.-]+)\/([\w.-]+)#(\d+)$/;

const mailboxField = z
  .string()
  .regex(MAILBOX_REF, "owner/repo#number")
  .describe(
    "The mailbox pull request to comment on, owner/repo#number — a draft, open pull request to which an attached assistant session is subscribed.",
  );

const bodyField = z
  .string()
  .min(1)
  .max(200)
  .describe(
    "The comment's entire body, exactly as posted — nothing is added. Pick something the record can match against what the subscribing session later says it received.",
  );

export interface WakeToolOptions {
  /** Test-only: the mailbox comment client. Production builds one
   * over the GitHub App, keyed by the mailbox's own repository. */
  mailboxComments?: MailboxComments;
}

function describeError(err: unknown): string {
  if (err instanceof NotAMailboxError) return err.message;
  if (err instanceof MailboxCommentError) {
    return `${err.message} (HTTP ${err.status}): ${err.body}`;
  }
  if (err instanceof Error) return err.message;
  return String(err);
}

export function registerWakeTools(
  server: McpServer,
  options: WakeToolOptions = {},
): void {
  const client = (owner: string, repo: string): MailboxComments =>
    options.mailboxComments ?? getDefaultMailboxComments(owner, repo);

  server.registerTool(
    "wake_mailbox_probe",
    {
      title: "Probe the mailbox wake path",
      description:
        "Posts one comment, as the service's own GitHub App, on a mailbox pull " +
        "request — the evidence P5-N043's criterion 1 needs, before the watch " +
        "tier's real code, that an App-authored comment is relayed to the " +
        "session subscribed to the mailbox. Refuses a pull request that is not " +
        "open or not a draft. Writes nothing to the plan or the journal: record " +
        "what this answers, and separately what the subscribing session says it " +
        "received, on the node's own note.",
      inputSchema: {
        mailbox: mailboxField,
        body: bodyField,
        session: z
          .string()
          .optional()
          .describe("Who is calling: not recorded, logged only."),
      },
    },
    async (input) => {
      const m = MAILBOX_REF.exec(input.mailbox);
      // Already validated by the schema's own regex; narrows for TS.
      const owner = m![1]!;
      const repo = m![2]!;
      try {
        const posted = await client(owner, repo).post(
          input.mailbox,
          input.body,
        );
        const structuredContent = {
          posted: true,
          mailbox: input.mailbox,
          commentId: posted.id,
          commentUrl: posted.htmlUrl,
          body: input.body,
        };
        return {
          content: [
            { type: "text", text: JSON.stringify(structuredContent, null, 2) },
          ],
          structuredContent,
        };
      } catch (err) {
        return {
          content: [{ type: "text", text: describeError(err) }],
          isError: true,
        };
      }
    },
  );
}
