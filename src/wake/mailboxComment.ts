/**
 * Posting a comment on a mailbox pull request through the installed
 * GitHub App (P5-N043, criterion 1). The specification's watch tier
 * rests on one thing not yet shown: that a comment the App itself
 * authors is relayed to the subscribing session, a relay being free
 * to drop automated authors (docs/specs/p5-n033-watches-and-triager.md,
 * "What the test showed, in three parts"). This is real, lasting
 * code, not a throwaway probe (D369, D371 on P5-N043): once the
 * evidence is in, it is either the wake path itself or is replaced by
 * the specification's proven fallback, a finished check on the
 * mailbox.
 *
 * A mailbox's own shape (docs/specs/p5-n033-watches-and-triager.md,
 * "The mailbox") is open and draft; this checks only that, not the
 * full refusal set criterion 2 gives `watch_set` (a registered
 * mailbox, a node's own pull request, the flag, the expiry), which
 * has no watch yet to refuse one for.
 */

import { parsePullRequestRef } from "../planRegister/pullRequests.js";

const GITHUB_API_BASE = "https://api.github.com";
const USER_AGENT = "project-orchestrator-service";

export class MailboxCommentError extends Error {
  readonly status: number;
  readonly body: string;

  constructor(message: string, status: number, body: string) {
    super(message);
    this.name = "MailboxCommentError";
    this.status = status;
    this.body = body;
  }
}

/** `ref` is not shaped like a mailbox: not open, or not a draft. */
export class NotAMailboxError extends Error {
  readonly ref: string;

  constructor(ref: string, why: string) {
    super(`${ref} is not a mailbox: ${why}`);
    this.name = "NotAMailboxError";
    this.ref = ref;
  }
}

export interface PostedComment {
  id: number;
  htmlUrl: string;
}

export interface MailboxComments {
  /** Posts `body` as a comment on the mailbox `ref` (`owner/repo#number`)
   * names, after confirming it is open and a draft. Throws
   * `NotAMailboxError` for one that is not, `MailboxCommentError` for
   * anything GitHub itself refused. */
  post(ref: string, body: string): Promise<PostedComment>;
  /** Confirms `ref` is open and a draft, without posting anything:
   * `watch_set`'s own validation (P5-N043, criterion 2), the same
   * check `post` makes before it comments. Throws the same two
   * errors `post` does. */
  checkOpenDraft(ref: string): Promise<void>;
}

async function safeText(res: Response): Promise<string> {
  try {
    return (await res.text()).slice(0, 2000);
  } catch {
    return "";
  }
}

export class GithubAppMailboxComments implements MailboxComments {
  private readonly getInstallationToken: () => Promise<string>;
  private readonly fetchImpl: typeof fetch;

  constructor(
    getInstallationToken: () => Promise<string>,
    fetchImpl: typeof fetch = fetch,
  ) {
    this.getInstallationToken = getInstallationToken;
    this.fetchImpl = fetchImpl;
  }

  private async call(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<Response> {
    const token = await this.getInstallationToken();
    return this.fetchImpl(`${GITHUB_API_BASE}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": USER_AGENT,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }

  private async checkOpenDraftParsed(
    ref: string,
    p: { owner: string; repo: string; number: number },
  ): Promise<void> {
    const prRes = await this.call(
      "GET",
      `/repos/${p.owner}/${p.repo}/pulls/${p.number}`,
    );
    if (!prRes.ok) {
      const hint =
        prRes.status === 403 || prRes.status === 404
          ? "; the GitHub App needs `Pull requests: Read and write` and to be installed on that repository"
          : "";
      throw new MailboxCommentError(
        `could not read ${ref}${hint}`,
        prRes.status,
        await safeText(prRes),
      );
    }
    const pr = (await prRes.json()) as { state: string; draft?: boolean };
    if (pr.state !== "open") throw new NotAMailboxError(ref, "it is not open");
    if (pr.draft !== true) throw new NotAMailboxError(ref, "it is not a draft");
  }

  async checkOpenDraft(ref: string): Promise<void> {
    const p = parsePullRequestRef(ref);
    if (!p) {
      throw new MailboxCommentError(`${ref} is not owner/repo#number`, 400, "");
    }
    await this.checkOpenDraftParsed(ref, p);
  }

  async post(ref: string, body: string): Promise<PostedComment> {
    const p = parsePullRequestRef(ref);
    if (!p) {
      throw new MailboxCommentError(`${ref} is not owner/repo#number`, 400, "");
    }
    await this.checkOpenDraftParsed(ref, p);

    const commentRes = await this.call(
      "POST",
      `/repos/${p.owner}/${p.repo}/issues/${p.number}/comments`,
      { body },
    );
    if (!commentRes.ok) {
      const hint =
        commentRes.status === 403 || commentRes.status === 404
          ? "; the GitHub App needs `Issues: Read and write` and to be installed on that repository"
          : "";
      throw new MailboxCommentError(
        `could not comment on ${ref}${hint}`,
        commentRes.status,
        await safeText(commentRes),
      );
    }
    const comment = (await commentRes.json()) as {
      id: number;
      html_url: string;
    };
    return { id: comment.id, htmlUrl: comment.html_url };
  }
}
