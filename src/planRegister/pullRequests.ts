/**
 * Pull requests, through the installed App (owner, 2026-11-11): a
 * node is done only when its pull requests are merged, and the
 * service merges them itself when the done decision is taken, so no
 * merge waits on a person. It also opens a pull request for a branch
 * that has none. A merge goes through GitHub's own merge endpoint, so
 * branch protection and required checks still decide; the service
 * also refuses a pull request whose checks are failing or still
 * running where no check is required.
 *
 * The App needs `Pull requests: Read and write` and to be installed
 * on each repository whose pull requests it merges.
 *
 * P2-N163: a refusal carries GitHub's own raw `mergeable` and
 * `mergeable_state`, and, where the merge endpoint itself was called,
 * its status and a bounded part of its body — never a token — beside
 * `NotMergeableError`'s own sentence, so the cause is read, not
 * guessed (docs/plans/p2-n163, the P2-N141 incident).
 *
 * P2-N165: `mergeable_state: "blocked"` is read again by GitHub's own
 * merge endpoint rather than refused on sight — GitHub's REST docs
 * leave `mergeable_state` itself undocumented, and the journal shows
 * a pull request merging clean minutes after one read `blocked`, so
 * the merge call is the one authority asked. When that call still
 * refuses a `blocked` reading, the refusal also carries GitHub's own
 * rules evaluation for the App's identity on the base branch: each
 * rule that applies, its ruleset, and whether the App can bypass it
 * (`current_user_can_bypass`), bounded, or which permission is
 * missing when the App cannot read it — never widened here.
 */

import type { StateStore } from "../model/store.js";

const GITHUB_API_BASE = "https://api.github.com";
const USER_AGENT = "project-orchestrator-service";
const PULL_REQUEST_REF = /^([\w.-]+)\/([\w.-]+)#(\d+)$/;

export interface PullRequestState {
  /** `owner/repo#number`. */
  ref: string;
  open: boolean;
  merged: boolean;
  draft: boolean;
  /** GitHub's raw `mergeable`: null while GitHub has not computed it. */
  mergeable: boolean | null;
  /** GitHub's `mergeable_state`: clean, unstable, blocked, dirty,
   * behind, draft, has_hooks or unknown. */
  mergeableState: string;
  headSha: string;
  /** The name of the branch this pull request merges into (P2-N165):
   * where the rules evaluation for a `blocked` reading is read. */
  baseRef: string;
  /** GitHub's `merge_commit_sha`: the commit the merge landed as, once
   * `merged` is true; null before then (P5-N056, criterion 2 — the
   * showcase reads a merged task's files here, never at `headSha`,
   * which the base branch may have moved past). */
  mergeCommitSha: string | null;
}

export interface PullRequests {
  get(ref: string): Promise<PullRequestState>;
  /** Merges with a merge commit, only if the head is still `headSha`.
   * Throws `MergeCallRefused` when GitHub's merge endpoint itself
   * refuses the merge (HTTP 405 or 409). */
  merge(ref: string, headSha: string): Promise<{ sha: string }>;
  /** Opens a pull request from `branch` into the repository's default
   * branch; answers its `owner/repo#number`. */
  create(request: {
    repo: string;
    branch: string;
    title: string;
    body: string;
  }): Promise<string>;
  /** GitHub's rules evaluation for the App's own identity on `branch`
   * (P2-N165, criterion 1), read from the same repository as `ref`:
   * each rule that applies, its ruleset, and whether the App can
   * bypass it, bounded; or which permission is missing when the App's
   * own permissions do not allow the read. Never throws. */
  rulesForBranch(ref: string, branch: string): Promise<RulesEvaluation>;
  /** Every file `ref` changes, paged at 100, every page read, a
   * rename carrying both `filename` and `previousFilename` (P6-N005,
   * child A2, the specification's "The GitHub reads"). Throws when
   * GitHub cannot be read, or when the pull request changed more than
   * `MAX_CHANGED_FILES` files, the endpoint's own cap. */
  changedFiles(ref: string): Promise<ChangedFile[]>;
  /** The default branch of `repo`, `owner/name` (the specification's
   * "The GitHub reads"). Throws when GitHub cannot be read. */
  defaultBranch(repo: string): Promise<string>;
  /** Posts one comment on `ref` (P2-N255, the superseded pull
   * request): the App's `Pull requests: Read and write` permission,
   * the same grant `merge` uses. Throws when GitHub refuses it. */
  comment(ref: string, body: string): Promise<void>;
  /** Closes `ref` without merging (P2-N255, the superseded pull
   * request): the same grant `comment` uses. Throws when GitHub
   * refuses it. */
  close(ref: string): Promise<void>;
}

/** One file an execute close's pull request changed (the
 * specification, The GitHub reads): `previousFilename` is set only
 * for a rename, which touches both paths. `status`, `additions`,
 * `deletions` and `patch` are GitHub's own, read the same call
 * (P6-N009, child A1, "The files"): optional, since every caller
 * before that node named only `filename` and `previousFilename`. */
export interface ChangedFile {
  filename: string;
  previousFilename?: string;
  /** GitHub's own: `added`, `removed`, `modified`, `renamed`,
   * `copied`, `changed` or `unchanged`. */
  status?: string;
  additions?: number;
  deletions?: number;
  /** The unified diff hunks for this file alone, with no `diff --git`
   * header; absent for a binary file or one GitHub does not compute a
   * patch for (too large, or a pure rename with no content change). */
  patch?: string;
}

/** The endpoint's own cap on a pull request's changed files (the
 * specification, The GitHub reads): past it, a close is refused
 * naming the cap rather than judged against a partial list (RU-013). */
export const MAX_CHANGED_FILES = 3000;

export class PullRequestError extends Error {
  readonly status: number;
  readonly body: string;
  constructor(message: string, status: number, body: string) {
    super(message);
    this.name = "PullRequestError";
    this.status = status;
    this.body = body;
  }
}

/** One rule GitHub's branch-rules read named as applying to the base
 * branch, and what it says for the App's own identity (P2-N165,
 * criterion 1). `rulesetName` is `null` when the ruleset itself could
 * not be read (its own call failed after the branch-rules read
 * succeeded) but is still named by `rulesetId`. */
export interface BranchRuleEvaluation {
  type: string;
  rulesetId: number;
  rulesetName: string | null;
  /** GitHub's own `current_user_can_bypass` for this ruleset, read
   * for the identity making the call: `always`, `pull_requests_only`,
   * `never` or `exempt`. */
  canBypass: string;
}

/** The at-most `MAX_RULES` rules GitHub named for a branch, each with
 * its ruleset and bypass answer, and how many more applied but were
 * left out (P2-N165, criterion 1, bounded); or, when the App's own
 * permissions did not allow the read, one sentence naming why,
 * without widening the App. */
export type RulesEvaluation =
  { rules: BranchRuleEvaluation[]; omitted: number } | { unavailable: string };

/** At most this many rules are read in full; the rest are counted,
 * never fetched (P2-N165, criterion 1, bounded). */
export const MAX_RULES = 20;

/** GitHub's own raw answer behind a `NotMergeableError`, read at the
 * moment of refusal (P2-N163, criterion 1): never guessed, never a
 * token. `mergeCall` is set only when the merge endpoint itself was
 * called and refused it (HTTP 405 or 409); a pull request refused
 * before that call (draft, dirty, blocked, …) carries `mergeCall:
 * undefined`. `rules` is set only when a `blocked` reading was the
 * one refused by the merge call (P2-N165, criterion 1). */
export interface MergeRefusalDetail {
  mergeable: boolean | null;
  mergeableState: string;
  mergeCall?: { status: number; body: string };
  rules?: RulesEvaluation;
}

/** A pull request that cannot be merged now, and why. Nothing is
 * committed when this is thrown. */
export class NotMergeableError extends Error {
  readonly ref: string;
  /** The one-sentence cause, without the `${ref} cannot be merged: `
   * prefix `message` carries it with. */
  readonly why: string;
  readonly detail: MergeRefusalDetail;
  constructor(ref: string, why: string, detail: MergeRefusalDetail) {
    super(`${ref} cannot be merged: ${why}`);
    this.name = "NotMergeableError";
    this.ref = ref;
    this.why = why;
    this.detail = detail;
  }
}

/** Thrown by `PullRequests.merge` when GitHub's merge endpoint itself
 * refuses the merge (HTTP 405: not mergeable; 409: the head moved
 * since it was read) — the pull request looked mergeable at the last
 * `get`, and GitHub's own merge call said otherwise. `ensureMerged`
 * is the only caller, and wraps this into a `NotMergeableError`
 * carrying both the last read and this call's own status and body. */
export class MergeCallRefused extends Error {
  readonly status: number;
  readonly body: string;
  constructor(status: number, body: string) {
    super(`GitHub refused the merge (HTTP ${status})`);
    this.name = "MergeCallRefused";
    this.status = status;
    this.body = body;
  }
}

export function parsePullRequestRef(
  ref: string,
): { owner: string; repo: string; number: number } | null {
  const m = PULL_REQUEST_REF.exec(ref);
  return m ? { owner: m[1]!, repo: m[2]!, number: Number(m[3]) } : null;
}

const WHY_NOT: Readonly<Record<string, string>> = {
  unstable: "its checks are failing or still running",
  blocked:
    "branch protection is not satisfied: a required check or review is missing",
  dirty: "it conflicts with its base branch",
  behind:
    "its branch is behind its base and the repository requires it up to date",
  draft: "it is a draft",
  unknown: "GitHub has not computed mergeability yet; call again in a moment",
};

/** Whether `mergeable_state` means GitHub will accept a merge now,
 * and the reason in words when it will not — the same vocabulary
 * `ensureMerged` enforces below, reused wherever a pull request's
 * mergeability is shown without merging it (the node panel, P5-N036).
 *
 * The sentence is kept only to what `mergeableState` itself says
 * (P2-N163, criterion 2): `unknown` (GitHub's own value for "not
 * computed yet", paired with `mergeable: null`) is reported as not
 * yet computed, never as blocked or any other named cause, and an
 * unrecognized state names itself literally rather than guessing. */
export function mergeableStateReason(mergeableState: string): string | null {
  if (mergeableState === "clean" || mergeableState === "has_hooks") {
    return null;
  }
  return WHY_NOT[mergeableState] ?? `GitHub reports ${mergeableState}`;
}

/** The head a pull request must still have to be merged: the head it
 * had when `task`, the last task that worked on it, closed. */
export interface ExpectedHead {
  sha: string;
  task: string;
}

export interface EnsureMergedResult {
  /** Merged by this call. */
  merged: string[];
  /** Already merged before it. */
  already: string[];
  /** Each merge's commit sha, one per entry of `merged`, in the same
   * order (P2-N080, F5): the merge watch is opened on these, never on
   * `already`, which this call did not merge. */
  mergeCommits: Array<{ ref: string; sha: string }>;
  /** Closed and unmerged, each left out because `superseded` names
   * the pull request that replaced it (P2-N146), with that name. */
  leftOut: Array<{ ref: string; replacedBy: string }>;
}

/** The retry bound `ensureMerged` names in its own doc comment below
 * (P2-N163, criterion 3): how many times a still-`unknown`
 * mergeability is read again. */
export const UNKNOWN_RETRIES = 3;
/** The wait between each of `UNKNOWN_RETRIES` reads, in milliseconds. */
export const UNKNOWN_RETRY_WAIT_MS = 1000;

function detailOf(pr: PullRequestState): MergeRefusalDetail {
  return { mergeable: pr.mergeable, mergeableState: pr.mergeableState };
}

/**
 * Merges each pull request that is not merged yet. Throws
 * `NotMergeableError` at the first that cannot be merged; those before
 * it stay merged, and calling again continues from there. Every
 * `NotMergeableError` this throws carries GitHub's raw `mergeable` and
 * `mergeable_state` from the read that led to it (P2-N163, criterion
 * 1), and, when the merge endpoint itself was called and refused,
 * that call's status and bounded body too.
 *
 * `expected` names, for a pull request, the head it had when the last
 * task that worked on it closed. A pull request whose head has moved
 * since is refused (owner, 2026-11-16): the commits after that close
 * belong to no task, so no task's cost covers them and no verification
 * was asked to read them.
 *
 * `superseded` names, for a pull request, the one a later closed
 * execute task on the same node opened in its place (P2-N146). A
 * closed, unmerged pull request named there is left out of the merge
 * rather than refused; one not named there is refused as before.
 *
 * A `mergeableState` of `unknown` (`mergeable: null`) is read again up
 * to `UNKNOWN_RETRIES` times, `UNKNOWN_RETRY_WAIT_MS` apart — at most
 * `UNKNOWN_RETRIES * UNKNOWN_RETRY_WAIT_MS` added, well inside the
 * gateway's own time limit (template.yaml's 29s Lambda timeout and the
 * enlistment file's 30s per-server timeout) even beside this call's
 * other GitHub round trips (P2-N163, criterion 3).
 */
export async function ensureMerged(
  client: () => PullRequests,
  refs: readonly string[],
  wait: (ms: number) => Promise<void> = (ms) =>
    new Promise((resolve) => setTimeout(resolve, ms)),
  expected: ReadonlyMap<string, ExpectedHead> = new Map(),
  superseded: ReadonlyMap<string, string> = new Map(),
): Promise<EnsureMergedResult> {
  const result: EnsureMergedResult = {
    merged: [],
    already: [],
    mergeCommits: [],
    leftOut: [],
  };
  if (refs.length === 0) return result;
  const prs = client();
  for (const ref of [...new Set(refs)]) {
    let pr = await prs.get(ref);
    if (pr.merged) {
      result.already.push(ref);
      continue;
    }
    if (!pr.open) {
      const replacedBy = superseded.get(ref);
      if (replacedBy !== undefined) {
        result.leftOut.push({ ref, replacedBy });
        continue;
      }
      throw new NotMergeableError(
        ref,
        "it was closed without merging",
        detailOf(pr),
      );
    }
    if (pr.draft) {
      throw new NotMergeableError(ref, WHY_NOT.draft!, detailOf(pr));
    }
    const want = expected.get(ref);
    if (want !== undefined && want.sha !== pr.headSha) {
      throw new NotMergeableError(
        ref,
        `it has commits made after ${want.task} closed (its head is ${pr.headSha.slice(0, 7)}; it was ${want.sha.slice(0, 7)} at that close), and work on a node needs an open task. A reviewer closes the verification as blocked, naming this, and the node offers the rework; the rework's close covers the commits`,
        detailOf(pr),
      );
    }
    // GitHub computes mergeability lazily: ask again, briefly, bounded
    // both in count and in time (the doc comment above).
    for (
      let i = 0;
      i < UNKNOWN_RETRIES &&
      (pr.mergeableState === "unknown" || pr.mergeable === null);
      i += 1
    ) {
      await wait(UNKNOWN_RETRY_WAIT_MS);
      pr = await prs.get(ref);
    }
    // `blocked` is not refused here (P2-N165, criterion 2): GitHub's
    // REST docs leave `mergeable_state` undocumented, and the journal
    // shows a pull request merging clean minutes after one read
    // `blocked`, so the merge call below is asked instead of guessed
    // from this reading. Every other named reason still refuses
    // without that call.
    const reason = mergeableStateReason(pr.mergeableState);
    if (reason !== null && pr.mergeableState !== "blocked") {
      throw new NotMergeableError(ref, reason, detailOf(pr));
    }
    let merge: { sha: string };
    try {
      merge = await prs.merge(ref, pr.headSha);
    } catch (err) {
      if (err instanceof MergeCallRefused) {
        const detail: MergeRefusalDetail = {
          ...detailOf(pr),
          mergeCall: { status: err.status, body: err.body },
        };
        // The rules evaluation is read only for the reading this
        // call attempted to get past and that GitHub's own merge
        // call still refused (P2-N165, criterion 1).
        if (pr.mergeableState === "blocked") {
          detail.rules = await prs.rulesForBranch(ref, pr.baseRef);
        }
        throw new NotMergeableError(
          ref,
          `GitHub refused the merge (HTTP ${err.status}): ${err.body}`,
          detail,
        );
      }
      throw err;
    }
    result.merged.push(ref);
    result.mergeCommits.push({ ref, sha: merge.sha });
  }
  return result;
}

async function safeText(res: Response): Promise<string> {
  try {
    return (await res.text()).slice(0, 2000);
  } catch {
    return "";
  }
}

export class GithubAppPullRequests implements PullRequests {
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

  private async fail(what: string, res: Response): Promise<never> {
    const hint =
      res.status === 403 || res.status === 404
        ? "; the GitHub App needs `Pull requests: Read and write` and to be installed on that repository"
        : "";
    throw new PullRequestError(
      `${what}${hint}`,
      res.status,
      await safeText(res),
    );
  }

  async get(ref: string): Promise<PullRequestState> {
    const p = parsePullRequestRef(ref);
    if (!p)
      throw new PullRequestError(`${ref} is not owner/repo#number`, 400, "");
    const res = await this.call(
      "GET",
      `/repos/${p.owner}/${p.repo}/pulls/${p.number}`,
    );
    if (!res.ok) return this.fail(`could not read ${ref}`, res);
    const body = (await res.json()) as {
      state: string;
      merged: boolean;
      draft?: boolean;
      mergeable?: boolean | null;
      mergeable_state?: string;
      head: { sha: string };
      base: { ref: string };
      merge_commit_sha?: string | null;
    };
    return {
      ref,
      open: body.state === "open",
      merged: body.merged === true,
      draft: body.draft === true,
      mergeable: body.mergeable ?? null,
      mergeableState: body.mergeable_state ?? "unknown",
      headSha: body.head.sha,
      baseRef: body.base.ref,
      mergeCommitSha:
        body.merged === true ? (body.merge_commit_sha ?? null) : null,
    };
  }

  async merge(ref: string, headSha: string): Promise<{ sha: string }> {
    const p = parsePullRequestRef(ref);
    if (!p)
      throw new PullRequestError(`${ref} is not owner/repo#number`, 400, "");
    const res = await this.call(
      "PUT",
      `/repos/${p.owner}/${p.repo}/pulls/${p.number}/merge`,
      { sha: headSha, merge_method: "merge" },
    );
    // 405: not mergeable; 409: the head moved since it was read.
    // `ensureMerged` is the only caller and wraps this with the
    // mergeable/mergeable_state it last read (P2-N163, criterion 1).
    if (res.status === 405 || res.status === 409) {
      throw new MergeCallRefused(res.status, await safeText(res));
    }
    if (!res.ok) return this.fail(`could not merge ${ref}`, res);
    const body = (await res.json()) as { sha: string };
    return { sha: body.sha };
  }

  async rulesForBranch(ref: string, branch: string): Promise<RulesEvaluation> {
    const p = parsePullRequestRef(ref);
    if (!p)
      throw new PullRequestError(`${ref} is not owner/repo#number`, 400, "");
    const rulesRes = await this.call(
      "GET",
      `/repos/${p.owner}/${p.repo}/rules/branches/${encodeURIComponent(branch)}`,
    );
    if (rulesRes.status === 403) {
      return {
        unavailable:
          "the GitHub App needs `Metadata: Read-only` to read the branch's rules",
      };
    }
    if (!rulesRes.ok) {
      return {
        unavailable: `could not read the rules of ${p.owner}/${p.repo}@${branch} (HTTP ${rulesRes.status}): ${await safeText(rulesRes)}`,
      };
    }
    const found = (await rulesRes.json()) as Array<{
      type: string;
      ruleset_id?: number;
    }>;
    const limited = found.slice(0, MAX_RULES);
    const omitted = found.length - limited.length;
    const rulesetIds = [
      ...new Set(
        limited
          .map((r) => r.ruleset_id)
          .filter((id): id is number => id !== undefined),
      ),
    ];
    const rulesetInfo = new Map<
      number,
      { name: string | null; canBypass: string }
    >();
    for (const id of rulesetIds) {
      const rsRes = await this.call(
        "GET",
        `/repos/${p.owner}/${p.repo}/rulesets/${id}`,
      );
      if (rsRes.status === 403) {
        return {
          unavailable:
            "the GitHub App needs `Metadata: Read-only` to read a ruleset's bypass answer",
        };
      }
      if (!rsRes.ok) {
        rulesetInfo.set(id, { name: null, canBypass: "unreadable" });
        continue;
      }
      const rsBody = (await rsRes.json()) as {
        name: string;
        current_user_can_bypass?: string;
      };
      rulesetInfo.set(id, {
        name: rsBody.name,
        canBypass: rsBody.current_user_can_bypass ?? "unknown",
      });
    }
    const rules: BranchRuleEvaluation[] = limited.map((r) => {
      const info =
        r.ruleset_id === undefined ? undefined : rulesetInfo.get(r.ruleset_id);
      return {
        type: r.type,
        rulesetId: r.ruleset_id ?? -1,
        rulesetName: info?.name ?? null,
        canBypass: info?.canBypass ?? "unreadable",
      };
    });
    return { rules, omitted };
  }

  async create(request: {
    repo: string;
    branch: string;
    title: string;
    body: string;
  }): Promise<string> {
    if (!/^[\w.-]+\/[\w.-]+$/.test(request.repo)) {
      throw new PullRequestError(`${request.repo} is not owner/repo`, 400, "");
    }
    const base = await this.defaultBranch(request.repo);
    const res = await this.call("POST", `/repos/${request.repo}/pulls`, {
      head: request.branch,
      base,
      title: request.title,
      body: request.body,
    });
    if (!res.ok) {
      return this.fail(
        `could not open a pull request for ${request.branch} on ${request.repo}`,
        res,
      );
    }
    const body = (await res.json()) as { number: number };
    return `${request.repo}#${body.number}`;
  }

  async defaultBranch(repo: string): Promise<string> {
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) {
      throw new PullRequestError(`${repo} is not owner/repo`, 400, "");
    }
    const res = await this.call("GET", `/repos/${repo}`);
    if (!res.ok) return this.fail(`could not read ${repo}`, res);
    const body = (await res.json()) as { default_branch: string };
    return body.default_branch;
  }

  async changedFiles(ref: string): Promise<ChangedFile[]> {
    const p = parsePullRequestRef(ref);
    if (!p)
      throw new PullRequestError(`${ref} is not owner/repo#number`, 400, "");
    const out: ChangedFile[] = [];
    for (let page = 1; ; page += 1) {
      const res = await this.call(
        "GET",
        `/repos/${p.owner}/${p.repo}/pulls/${p.number}/files?per_page=100&page=${page}`,
      );
      if (!res.ok) {
        return this.fail(`could not read ${ref}'s changed files`, res);
      }
      const body = (await res.json()) as Array<{
        filename: string;
        previous_filename?: string;
        status: string;
        additions: number;
        deletions: number;
        patch?: string;
      }>;
      for (const f of body) {
        out.push({
          filename: f.filename,
          ...(f.previous_filename !== undefined
            ? { previousFilename: f.previous_filename }
            : {}),
          status: f.status,
          additions: f.additions,
          deletions: f.deletions,
          ...(f.patch !== undefined ? { patch: f.patch } : {}),
        });
      }
      if (out.length > MAX_CHANGED_FILES) {
        throw new PullRequestError(
          `${ref} changed more than ${MAX_CHANGED_FILES} files, the endpoint's own cap; a close cannot judge them all`,
          0,
          "",
        );
      }
      if (body.length < 100) break;
    }
    return out;
  }

  async comment(ref: string, body: string): Promise<void> {
    const p = parsePullRequestRef(ref);
    if (!p)
      throw new PullRequestError(`${ref} is not owner/repo#number`, 400, "");
    const res = await this.call(
      "POST",
      `/repos/${p.owner}/${p.repo}/issues/${p.number}/comments`,
      { body },
    );
    if (!res.ok) return this.fail(`could not comment on ${ref}`, res);
  }

  async close(ref: string): Promise<void> {
    const p = parsePullRequestRef(ref);
    if (!p)
      throw new PullRequestError(`${ref} is not owner/repo#number`, 400, "");
    const res = await this.call(
      "PATCH",
      `/repos/${p.owner}/${p.repo}/pulls/${p.number}`,
      { state: "closed" },
    );
    if (!res.ok) return this.fail(`could not close ${ref}`, res);
  }
}

/** `rules` in one sentence (P2-N165, criterion 1): each rule with its
 * ruleset and bypass answer, how many more applied but were left out,
 * or the one sentence naming why the read was unavailable. */
export function rulesEvaluationText(rules: RulesEvaluation): string {
  if ("unavailable" in rules) return rules.unavailable;
  if (rules.rules.length === 0) return "no rule applies to the base branch.";
  const named = rules.rules
    .map(
      (r) =>
        `${r.type} (ruleset ${r.rulesetName === null ? "unreadable" : JSON.stringify(r.rulesetName)}, id ${r.rulesetId}): can bypass ${r.canBypass}`,
    )
    .join("; ");
  const more = rules.omitted > 0 ? `, ${rules.omitted} more not read` : "";
  return `${named}${more}.`;
}

/** GitHub's raw answer behind a `NotMergeableError`, in one sentence
 * (P2-N163, criterion 1): the same text for every caller that shows a
 * refusal — the MCP tool answer and the view's accept-review action
 * alike (criterion 4), since both read it off the one error. Carries
 * the rules evaluation too when a `blocked` reading set it (P2-N165,
 * criterion 1). */
export function mergeRefusalRawText(err: NotMergeableError): string {
  const { mergeable, mergeableState, mergeCall, rules } = err.detail;
  const call =
    mergeCall === undefined
      ? ""
      : ` The merge call itself answered HTTP ${mergeCall.status}: ${mergeCall.body}.`;
  const rulesText =
    rules === undefined
      ? ""
      : ` GitHub's rules evaluation for this identity: ${rulesEvaluationText(rules)}`;
  return `GitHub's own answer: mergeable ${String(mergeable)}, mergeable_state ${mergeableState}.${call}${rulesText}`;
}

/** A refused merge's journal line (P2-N163, criterion 1), parsed by
 * nobody yet: a record for a person to read, carrying the same raw
 * fields `NotMergeableError.detail` does. */
export interface MergeRefusedLine {
  readonly ts: string;
  readonly event: "merge-refused";
  readonly node: string | null;
  readonly task: string | null;
  readonly session: string | null;
  readonly ref: string;
  readonly mergeable: boolean | null;
  readonly mergeableState: string;
  readonly mergeCall: { readonly status: number; readonly body: string } | null;
  readonly reason: string;
  /** GitHub's rules evaluation for the App's identity on the base
   * branch, set only for a refusal that followed a `blocked` reading
   * (P2-N165, criterion 1); `null` otherwise. */
  readonly rules: RulesEvaluation | null;
}

/** Appends one `merge-refused` journal line for a `NotMergeableError`
 * `ensureMerged` threw (P2-N163, criterion 1): GitHub's own raw answer
 * beside the service's one-sentence cause, so a refusal is read from
 * the journal and not only from the moment's answer. A commit of its
 * own, the way `appendMergeWatchLines` (src/fire/run.ts) opens a
 * `merge-watch` line: nothing about the node or the task's write is
 * retried because of it. */
export async function appendMergeRefusalLine(
  store: StateStore,
  err: NotMergeableError,
  context: { node: string | null; task: string | null; session: string | null },
  now: Date,
): Promise<void> {
  const ts = now.toISOString().replace(/\.\d{3}Z$/, "Z");
  await store.appendJournalLine(`${err.ref}: merge refused`, () =>
    JSON.stringify({
      ts,
      event: "merge-refused",
      node: context.node,
      task: context.task,
      session: context.session,
      ref: err.ref,
      mergeable: err.detail.mergeable,
      mergeableState: err.detail.mergeableState,
      mergeCall: err.detail.mergeCall ?? null,
      reason: err.why,
      rules: err.detail.rules ?? null,
    } satisfies MergeRefusedLine),
  );
}

/** Parses every `merge-refused` line of a journal's text (P5-N101,
 * child 4, "Rework and refusals"): the first reader of a line this
 * module has only written until now. A line that is not JSON, or
 * JSON missing a field this shape needs, is skipped rather than
 * thrown on (mirrors `src/fire/ledger.ts`'s `parseJournal`). */
export function parseMergeRefusedLines(text: string): MergeRefusedLine[] {
  const out: MergeRefusedLine[] = [];
  for (const rawLine of text.split("\n")) {
    const trimmed = rawLine.trim();
    if (trimmed === "") continue;
    let value: unknown;
    try {
      value = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (typeof value !== "object" || value === null) continue;
    const obj = value as Record<string, unknown>;
    if (
      obj.event === "merge-refused" &&
      typeof obj.ts === "string" &&
      typeof obj.ref === "string" &&
      typeof obj.mergeableState === "string" &&
      typeof obj.reason === "string"
    ) {
      out.push({
        ts: obj.ts,
        event: "merge-refused",
        node: typeof obj.node === "string" ? obj.node : null,
        task: typeof obj.task === "string" ? obj.task : null,
        session: typeof obj.session === "string" ? obj.session : null,
        ref: obj.ref,
        mergeable: typeof obj.mergeable === "boolean" ? obj.mergeable : null,
        mergeableState: obj.mergeableState,
        mergeCall:
          typeof obj.mergeCall === "object" && obj.mergeCall !== null
            ? (obj.mergeCall as MergeRefusedLine["mergeCall"])
            : null,
        reason: obj.reason,
        rules: (obj.rules ?? null) as MergeRefusedLine["rules"],
      });
    }
  }
  return out;
}
