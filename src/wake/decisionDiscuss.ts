/**
 * "Discuss with the assistant" (P5-N051, criterion 3): the node
 * panel's own button, beside each open decision, posts one wake
 * comment naming the decision's identifier and nothing else of its
 * content to the mailbox a session has registered
 * (src/watch/ledger.ts's `latestRegisteredMailbox`). The call is
 * recorded in the journal with the decision and the time (criterion
 * 4) — never closing, changing or gating the decision itself — and a
 * second call for the same decision within `DISCUSS_REPEAT_MINUTES`
 * of an already-recorded one posts nothing, naming that instead.
 *
 * This is the view's own write, not a session's: it runs no
 * invariant check and touches no node, so it goes through
 * `StateStore.appendJournalLine` exactly as `watch_set`'s own
 * `mailbox-registered` and `watch-set` lines do, never `write`.
 */

import {
  MailboxCommentError,
  NotAMailboxError,
  type MailboxComments,
} from "./mailboxComment.js";
import type { StateStore } from "../model/store.js";

export const DISCUSS_REPEAT_MINUTES = 10;

export interface DecisionDiscussedLine {
  readonly ts: string;
  readonly decisionId: string;
}

function isString(value: unknown): value is string {
  return typeof value === "string";
}

function parseLine(raw: string): Record<string, unknown> | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : null;
}

/** Every `decision-discussed` line of a journal's text, the same
 * tolerant parse `src/watch/ledger.ts` gives its own lines: one that
 * is not JSON, or is missing a field, is skipped rather than thrown
 * on. */
export function parseDecisionDiscussed(text: string): DecisionDiscussedLine[] {
  const out: DecisionDiscussedLine[] = [];
  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    if (line === "") continue;
    const obj = parseLine(line);
    if (
      obj !== null &&
      obj.event === "decision-discussed" &&
      isString(obj.ts) &&
      isString(obj.decisionId)
    ) {
      out.push({ ts: obj.ts, decisionId: obj.decisionId });
    }
  }
  return out;
}

/** The latest call recorded for `decisionId`, or null for none. */
export function lastDiscussedAt(
  lines: readonly DecisionDiscussedLine[],
  decisionId: string,
): string | null {
  let latest: string | null = null;
  for (const line of lines) {
    if (line.decisionId !== decisionId) continue;
    if (latest === null || line.ts > latest) latest = line.ts;
  }
  return latest;
}

export interface DiscussResult {
  readonly posted: boolean;
  readonly message: string;
}

const MAILBOX_REF = /^([\w.-]+)\/([\w.-]+)#\d+$/;

function describeMailboxError(err: unknown): string {
  if (err instanceof NotAMailboxError) return err.message;
  if (err instanceof MailboxCommentError) {
    return `${err.message} (HTTP ${err.status}): ${err.body}`;
  }
  return err instanceof Error ? err.message : String(err);
}

/**
 * Posts the wake comment naming `decisionId`, through
 * `mailboxComments`, to `mailbox` — unless `mailbox` is null (no
 * session has registered one) or a call for the same decision already
 * landed within `DISCUSS_REPEAT_MINUTES` (read from `journalText`,
 * the journal at the commit this call started from). Records the call
 * in the journal only once it is actually posted: never on a refusal,
 * so a refusal is never the thing a later repeat-guard sees. Never
 * throws — a failure to comment is named in the answer the same way
 * the other two refusals are, since nothing here closes, changes or
 * gates the decision either way.
 */
export async function discussDecision(
  store: StateStore,
  mailboxComments: (owner: string, repo: string) => MailboxComments,
  decisionId: string,
  mailbox: string | null,
  journalText: string,
  now: Date,
): Promise<DiscussResult> {
  if (mailbox === null) {
    return {
      posted: false,
      message:
        "No mailbox is registered: no attached assistant session has set a watch yet.",
    };
  }
  const already = lastDiscussedAt(
    parseDecisionDiscussed(journalText),
    decisionId,
  );
  if (already !== null) {
    const minutesAgo = (now.getTime() - Date.parse(already)) / 60_000;
    if (minutesAgo < DISCUSS_REPEAT_MINUTES) {
      return {
        posted: false,
        message: `A call is already made for ${decisionId}, ${Math.max(0, Math.round(minutesAgo))} minute(s) ago.`,
      };
    }
  }
  const m = MAILBOX_REF.exec(mailbox);
  if (!m) {
    return { posted: false, message: `${mailbox} is not owner/repo#number.` };
  }
  try {
    await mailboxComments(m[1]!, m[2]!).post(mailbox, decisionId);
  } catch (err) {
    return {
      posted: false,
      message: `Could not post to ${mailbox}: ${describeMailboxError(err)}`,
    };
  }
  const ts = now.toISOString().replace(/\.\d{3}Z$/, "Z");
  await store.appendJournalLine(`${decisionId}: discuss call posted`, () =>
    JSON.stringify({ ts, event: "decision-discussed", decisionId }),
  );
  return { posted: true, message: `Posted on ${mailbox}.` };
}
