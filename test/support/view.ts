/**
 * Shared fakes and HTML readers for the web view's tests (node
 * P2-N021, task E1). No real credential appears here: every token is a
 * literal containing the word `fake` (criterion V28).
 */

import { expect } from "vitest";

import { createHash } from "node:crypto";

import type {
  CommitRequest,
  CommitResult,
  GitWriter,
} from "../../src/planRegister/gitWriter.js";
import { GitConflictError } from "../../src/planRegister/gitWriter.js";
import type {
  CommitReader,
  ResolvedCommit,
} from "../../src/planRegister/registerFetcher.js";
import { GithubFetchError } from "../../src/planRegister/registerFetcher.js";
import {
  MergeCallRefused,
  PullRequestError,
  type ChangedFile,
  type PullRequestState,
  type PullRequests,
  type RulesEvaluation,
} from "../../src/planRegister/pullRequests.js";
import type {
  PullRequestDetail,
  PullRequestDetails,
  PullRequestDetailsAnswer,
  UnreadablePullRequest,
} from "../../src/planRegister/pullRequestDetails.js";
import type {
  CheckSummary,
  CommitChecks,
} from "../../src/planRegister/commitChecks.js";
import { PreviewDispatchError } from "../../src/planRegister/previewDispatch.js";
import type { PreviewDispatch } from "../../src/planRegister/previewDispatch.js";
import { ToolRunError } from "../../src/planRegister/toolRunClient.js";
import type {
  ToolDispatch,
  ToolDispatchResult,
  ToolRunReadResult,
  ToolRunReader,
} from "../../src/planRegister/toolRunClient.js";
import type {
  ToolReportArtifact,
  ToolReportReader,
} from "../../src/toolRun/report.js";
import type {
  StoredVersionMarker,
  VersionMarker,
  VersionMarkerData,
} from "../../src/marker/s3Marker.js";
import {
  ShowcaseFileNotFoundError,
  ShowcaseFileTooLargeError,
  type ShowcaseFileReader,
  type ShowcaseFileStat,
} from "../../src/planRegister/showcaseFiles.js";
import { signViewCookie } from "../../src/view/viewAuth.js";
import { VIEW_COOKIE_NAME } from "../../src/view/viewAuth.js";

export const FAKE_VIEW_TOKEN = "fake-view-token-for-tests";
export const FAKE_MCP_TOKEN = "fake-mcp-token-for-tests";
export const OWNER = "majodali";
export const REPO = "project-orchestrator";

export const SHA_A = "a".repeat(40);
export const SHA_B = "b".repeat(40);
export const SHA_C = "c0ffee".padEnd(40, "1");

/** The fixed clock the view tests run on. */
export const NOW = new Date("2026-10-30T12:00:00.000Z");
export const NOW_SECONDS = Math.floor(NOW.getTime() / 1000);

/**
 * A `CommitReader` over an in-memory repository: branch heads that a
 * test can move, and file content by SHA. It records every call.
 */
export class FakeRepository implements CommitReader, GitWriter {
  readonly owner: string;
  readonly repo: string;
  readonly defaultBranch = "main";
  readonly heads = new Map<string, string>();
  readonly files = new Map<string, Map<string, string>>();
  readonly resolveCalls: Array<string | undefined> = [];
  readonly readCalls: Array<{ sha: string; path: string }> = [];
  /** Runs after each resolution: lets a test move a head mid-page. */
  afterResolve: (() => void) | undefined;
  failRead: { path: string; status: number } | undefined;

  /** Defaults to the one project every other test fixture here
   * assumes; a second project (P2-N057) names its own. */
  constructor(owner: string = OWNER, repo: string = REPO) {
    this.owner = owner;
    this.repo = repo;
  }

  setFile(sha: string, path: string, content: string): void {
    const atSha = this.files.get(sha) ?? new Map<string, string>();
    atSha.set(path, content);
    this.files.set(sha, atSha);
  }

  async resolveRef(ref?: string): Promise<ResolvedCommit> {
    this.resolveCalls.push(ref);
    const name = ref ?? this.defaultBranch;
    let sha = this.heads.get(name);
    if (sha === undefined && /^[0-9a-f]{7,40}$/.test(name)) {
      sha = [...this.files.keys()].find((candidate) =>
        candidate.startsWith(name),
      );
    }
    if (sha === undefined) {
      throw new GithubFetchError(
        `could not resolve ref ${JSON.stringify(name)}`,
        422,
        "No commit found",
      );
    }
    this.afterResolve?.();
    // A deterministic stand-in tree SHA (node P2-N289, criterion 5):
    // this fake never actually builds a tree, so nothing reads it back
    // for its own content — only `GitWriter.commitFiles` callers that
    // pass it straight through need it to be *some* 40-character SHA.
    return { ref: name, sha, treeSha: `tree${sha}`.slice(0, 40) };
  }

  /** Every commit made through `commitFiles`, oldest first. */
  readonly commits: Array<{
    sha: string;
    parent: string;
    message: string;
    files: Map<string, string>;
  }> = [];

  /** A fast-forward commit on `branch`, as the GitHub writer makes it:
   * refused with `GitConflictError` when the head is not the expected
   * one. The new SHA is a hash of the parent and the files. */
  async commitFiles(request: CommitRequest): Promise<CommitResult> {
    const head = this.heads.get(request.branch);
    if (head !== request.expectedHeadSha) {
      throw new GitConflictError(
        request.branch,
        request.expectedHeadSha,
        head ?? null,
      );
    }
    const hash = createHash("sha1").update(
      request.expectedHeadSha + request.message,
    );
    for (const [path, content] of request.files)
      hash.update(path).update(content);
    const sha = hash.digest("hex");
    const files = new Map(this.files.get(request.expectedHeadSha) ?? []);
    for (const [path, content] of request.files) files.set(path, content);
    this.files.set(sha, files);
    this.heads.set(request.branch, sha);
    this.commits.push({
      sha,
      parent: request.expectedHeadSha,
      message: request.message,
      files: new Map(request.files),
    });
    return { sha };
  }

  async readFileAtSha(sha: string, path: string): Promise<string> {
    this.readCalls.push({ sha, path });
    if (!/^[0-9a-f]{40}$/.test(sha)) {
      throw new Error(`read by a non-SHA ref: ${sha}`);
    }
    if (this.failRead && this.failRead.path === path) {
      throw new GithubFetchError(
        `could not fetch ${path}`,
        this.failRead.status,
        "fake failure",
      );
    }
    const content = this.files.get(sha)?.get(path);
    if (content === undefined) {
      throw new GithubFetchError(`no ${path} at ${sha}`, 404, "Not Found");
    }
    return content;
  }
}

/**
 * Pull requests in memory. One a test never set up is open, clean and
 * unmerged, so a close that merges it succeeds; `set` overrides.
 */
export class FakePullRequests implements PullRequests {
  readonly states = new Map<string, Partial<PullRequestState>>();
  readonly merges: string[] = [];
  readonly created: Array<{ repo: string; branch: string; title: string }> = [];
  readonly comments: Array<{ ref: string; body: string }> = [];
  readonly closed: string[] = [];

  set(ref: string, state: Partial<PullRequestState>): void {
    this.states.set(ref, state);
  }

  /** A ref named here fails its next `comment` or `close` call (P2-N255),
   * as the App's write permission refusing it. */
  readonly commentOrCloseFailures = new Set<string>();

  failCommentOrClose(ref: string): void {
    this.commentOrCloseFailures.add(ref);
  }

  async comment(ref: string, body: string): Promise<void> {
    if (this.commentOrCloseFailures.has(ref)) {
      throw new PullRequestError(`could not comment on ${ref}`, 500, "");
    }
    this.comments.push({ ref, body });
  }

  async close(ref: string): Promise<void> {
    if (this.commentOrCloseFailures.has(ref)) {
      throw new PullRequestError(`could not close ${ref}`, 500, "");
    }
    this.closed.push(ref);
    this.states.set(ref, { ...this.states.get(ref), open: false });
  }

  /** A ref named here fails its next `merge` call with this status and
   * body, as `MergeCallRefused` (P2-N163): the pull request looked
   * mergeable at the last `get`, and GitHub's own merge call refused
   * it anyway. */
  readonly mergeFailures = new Map<string, { status: number; body: string }>();

  failMerge(ref: string, status: number, body: string): void {
    this.mergeFailures.set(ref, { status, body });
  }

  /** The rules evaluation `rulesForBranch` answers for a `ref`, set by
   * `setRules` (P2-N165); a `ref` never set answers one rule, bypass
   * `never`, of a readable ruleset. */
  readonly rules = new Map<string, RulesEvaluation>();

  setRules(ref: string, rules: RulesEvaluation): void {
    this.rules.set(ref, rules);
  }

  async get(ref: string): Promise<PullRequestState> {
    return {
      ref,
      open: true,
      merged: false,
      draft: false,
      mergeable: true,
      mergeableState: "clean",
      headSha: "e".repeat(40),
      baseRef: "main",
      mergeCommitSha: null,
      ...this.states.get(ref),
    };
  }

  async merge(ref: string): Promise<{ sha: string }> {
    const failure = this.mergeFailures.get(ref);
    if (failure !== undefined) {
      throw new MergeCallRefused(failure.status, failure.body);
    }
    this.merges.push(ref);
    this.states.set(ref, {
      ...this.states.get(ref),
      open: false,
      merged: true,
      mergeCommitSha: "m".repeat(40),
    });
    return { sha: "m".repeat(40) };
  }

  async rulesForBranch(ref: string): Promise<RulesEvaluation> {
    return (
      this.rules.get(ref) ?? {
        rules: [
          {
            type: "non_fast_forward",
            rulesetId: 1,
            rulesetName: "MainProtection",
            canBypass: "never",
          },
        ],
        omitted: 0,
      }
    );
  }

  async create(request: {
    repo: string;
    branch: string;
    title: string;
    body: string;
  }): Promise<string> {
    this.created.push({
      repo: request.repo,
      branch: request.branch,
      title: request.title,
    });
    return `${request.repo}#${900 + this.created.length}`;
  }

  /** `defaultBranch`'s answer for a repository not named here is
   * `"main"`, matching `get`'s own default `baseRef` (P6-N005, child
   * A2). */
  readonly defaultBranches = new Map<string, string>();

  setDefaultBranch(repo: string, branch: string): void {
    this.defaultBranches.set(repo, branch);
  }

  /** `changedFiles`'s answer for a `ref` not named here is `[]`. */
  readonly changedFilesByRef = new Map<string, ChangedFile[]>();

  setChangedFiles(ref: string, files: ChangedFile[]): void {
    this.changedFilesByRef.set(ref, files);
  }

  /** A `ref` or `repo` named here fails its next `changedFiles` or
   * `defaultBranch` call, as GitHub unreadable (P6-N005, child A2,
   * criterion 14). */
  readonly unreadable = new Set<string>();

  failRead(refOrRepo: string): void {
    this.unreadable.add(refOrRepo);
  }

  async changedFiles(ref: string): Promise<ChangedFile[]> {
    if (this.unreadable.has(ref)) {
      throw new PullRequestError(
        `could not read ${ref}'s changed files`,
        500,
        "",
      );
    }
    return this.changedFilesByRef.get(ref) ?? [];
  }

  async defaultBranch(repo: string): Promise<string> {
    if (this.unreadable.has(repo)) {
      throw new PullRequestError(`could not read ${repo}`, 500, "");
    }
    return this.defaultBranches.get(repo) ?? "main";
  }
}

/**
 * A fake pull request detail reader (P2-N087): `set` names one `ref`
 * readable with the given detail, `fail` names one unreadable with a
 * reason; a `ref` named by neither is readable with sensible
 * defaults, so most tests need only `set` the fields that matter.
 */
export class FakePullRequestDetails implements PullRequestDetails {
  readonly details = new Map<string, Partial<PullRequestDetail>>();
  readonly failures = new Map<string, string>();
  /** Every `describe` call's own `refs`, oldest first (node P2-N294):
   * a test asserts this stays empty to show a reading answered a
   * node panel with no GitHub call of its own. */
  readonly describeCalls: (readonly string[])[] = [];

  set(ref: string, detail: Partial<PullRequestDetail>): void {
    this.details.set(ref, detail);
  }

  fail(ref: string, reason: string): void {
    this.failures.set(ref, reason);
  }

  async describe(refs: readonly string[]): Promise<PullRequestDetailsAnswer> {
    this.describeCalls.push(refs);
    const readable: PullRequestDetail[] = [];
    const unreadable: UnreadablePullRequest[] = [];
    for (const ref of refs) {
      const reason = this.failures.get(ref);
      if (reason !== undefined) {
        unreadable.push({ ref, reason });
        continue;
      }
      const m = /^([\w.-]+\/[\w.-]+)#(\d+)$/.exec(ref);
      readable.push({
        ref,
        repository: m ? m[1]! : ref,
        number: m ? Number(m[2]) : 0,
        title: "A pull request",
        description: "What it does.",
        headSha: "e".repeat(40),
        open: true,
        merged: false,
        mergeable: true,
        mergeableState: "clean",
        mergeCommitSha: null,
        checks: [],
        ...this.details.get(ref),
      });
    }
    return { readable, unreadable };
  }
}

/**
 * A fake preview dispatcher (P2-N074): records every call; `failNext`
 * makes the next one throw, as a real dispatch failure would.
 */
/**
 * A fake commit-check reader (node P2-N294): `set` names what one SHA
 * answers; a SHA named by neither reads as "none ran". Records every
 * call's own SHA, oldest first, so a test can assert the kept reading
 * answered a page with no new call.
 */
export class FakeCommitChecks implements CommitChecks {
  readonly summaries = new Map<string, CheckSummary>();
  readonly calls: string[] = [];

  set(sha: string, summary: CheckSummary): void {
    this.summaries.set(sha, summary);
  }

  async summary(
    _owner: string,
    _repo: string,
    sha: string,
  ): Promise<CheckSummary> {
    this.calls.push(sha);
    return this.summaries.get(sha) ?? { state: "none", failing: [] };
  }
}

export class FakePreviewDispatch implements PreviewDispatch {
  readonly calls: Array<{
    owner: string;
    repo: string;
    workflowFile: string;
    pullRequestNumber: number;
  }> = [];
  private nextFailure: string | undefined;

  failNext(reason: string): void {
    this.nextFailure = reason;
  }

  async dispatch(input: {
    owner: string;
    repo: string;
    workflowFile: string;
    pullRequestNumber: number;
  }): Promise<void> {
    this.calls.push(input);
    if (this.nextFailure !== undefined) {
      const reason = this.nextFailure;
      this.nextFailure = undefined;
      throw new PreviewDispatchError(reason, 403, "fake failure");
    }
  }
}

/**
 * A fake tool-run client (P6-N007, child A2): `dispatch` and
 * `readVerdict` each record every call; a workflow not named in
 * `verdicts` reads `passed`, so a test with no stake in the dispatch
 * itself (such as A1's, test/toolsOnNode.test.ts) needs no setup for
 * an execute close to go through. `failDispatch`/`failRead` make the
 * next call of each throw once, as a real GitHub refusal would.
 */
export class FakeToolRun
  implements ToolDispatch, ToolRunReader, ToolReportReader
{
  readonly dispatches: Array<{
    owner: string;
    repo: string;
    workflowFile: string;
    ref: string;
    toolInputText: string;
  }> = [];
  readonly reads: Array<{
    owner: string;
    repo: string;
    workflowFile: string;
    headSha: string;
    dispatchedAt: Date;
    identifier: string;
  }> = [];
  readonly verdicts = new Map<string, ToolRunReadResult>();
  private refHeadShaValue = "f".repeat(40);
  private dispatchFailure: string | undefined;
  private readFailure: string | undefined;
  /** Keyed by run id (P5-N128): the artifacts `listArtifacts` answers
   * for that run, and the zip bytes `downloadArtifactZip` answers for
   * one of them, by artifact id. Unset answers an empty artifact list
   * and, for a download, throws (no artifact to download). */
  readonly artifactsByRun = new Map<number, ToolReportArtifact[]>();
  readonly zipByArtifact = new Map<number, Uint8Array>();
  readonly listArtifactCalls: Array<{
    owner: string;
    repo: string;
    runId: number;
  }> = [];
  readonly downloadCalls: Array<{
    owner: string;
    repo: string;
    artifactId: number;
  }> = [];
  private listArtifactsFailure: string | undefined;
  private downloadFailure: string | undefined;

  setVerdict(workflowFile: string, result: ToolRunReadResult): void {
    this.verdicts.set(workflowFile, result);
  }

  setArtifacts(runId: number, artifacts: ToolReportArtifact[]): void {
    this.artifactsByRun.set(runId, artifacts);
  }

  setArtifactZip(artifactId: number, zip: Uint8Array): void {
    this.zipByArtifact.set(artifactId, zip);
  }

  failListArtifacts(reason: string): void {
    this.listArtifactsFailure = reason;
  }

  failDownload(reason: string): void {
    this.downloadFailure = reason;
  }

  setRefHeadSha(sha: string): void {
    this.refHeadShaValue = sha;
  }

  failDispatch(reason: string): void {
    this.dispatchFailure = reason;
  }

  failRead(reason: string): void {
    this.readFailure = reason;
  }

  async dispatch(input: {
    owner: string;
    repo: string;
    workflowFile: string;
    ref: string;
    toolInputText: string;
  }): Promise<ToolDispatchResult> {
    this.dispatches.push(input);
    if (this.dispatchFailure !== undefined) {
      const reason = this.dispatchFailure;
      this.dispatchFailure = undefined;
      throw new ToolRunError(reason, 404, "fake failure");
    }
    return { refHeadSha: this.refHeadShaValue };
  }

  async readVerdict(input: {
    owner: string;
    repo: string;
    workflowFile: string;
    headSha: string;
    dispatchedAt: Date;
    identifier: string;
  }): Promise<ToolRunReadResult> {
    this.reads.push(input);
    if (this.readFailure !== undefined) {
      const reason = this.readFailure;
      this.readFailure = undefined;
      throw new ToolRunError(reason, 500, "fake failure");
    }
    return (
      this.verdicts.get(input.workflowFile) ?? {
        state: "passed",
        runUrl: `https://github.com/${input.owner}/${input.repo}/actions/runs/1`,
      }
    );
  }

  async listArtifacts(input: {
    owner: string;
    repo: string;
    runId: number;
  }): Promise<ToolReportArtifact[]> {
    this.listArtifactCalls.push(input);
    if (this.listArtifactsFailure !== undefined) {
      const reason = this.listArtifactsFailure;
      this.listArtifactsFailure = undefined;
      throw new ToolRunError(reason, 500, "fake failure");
    }
    return this.artifactsByRun.get(input.runId) ?? [];
  }

  async downloadArtifactZip(input: {
    owner: string;
    repo: string;
    artifactId: number;
  }): Promise<Uint8Array> {
    this.downloadCalls.push(input);
    if (this.downloadFailure !== undefined) {
      const reason = this.downloadFailure;
      this.downloadFailure = undefined;
      throw new ToolRunError(reason, 500, "fake failure");
    }
    const zip = this.zipByArtifact.get(input.artifactId);
    if (zip === undefined) {
      throw new ToolRunError("no such artifact", 404, "fake failure");
    }
    return zip;
  }
}

/**
 * A fake version marker (node P2-N025, C3): records every write and
 * every presigned-URL request, in memory, with no AWS SDK call.
 * `presignedUrl` answers a deterministic, inspectable URL, not a real
 * signature — a test checks the page carries it, not that S3 would
 * accept it.
 */
export class FakeVersionMarker implements VersionMarker {
  readonly writes: Array<{
    owner: string;
    repo: string;
    data: VersionMarkerData;
  }> = [];
  readonly presignCalls: Array<{ owner: string; repo: string }> = [];
  /** The marker's own current content, by `owner/repo` (node P2-N025,
   * C5): merged with the same defaults `S3VersionMarker.write` applies
   * (`version`/`unexpected` default to `null`), so `read` after a
   * `write` behaves the same way the real S3 object would. */
  readonly content = new Map<string, StoredVersionMarker>();
  /** Set to make the next `write`, `presignedUrl` or `read` call
   * throw, as a real AWS failure would — cleared after it throws
   * once. */
  failNextWrite: string | undefined;
  failNextPresign: string | undefined;
  failNextRead: string | undefined;

  async write(
    owner: string,
    repo: string,
    data: VersionMarkerData,
  ): Promise<void> {
    if (this.failNextWrite !== undefined) {
      const reason = this.failNextWrite;
      this.failNextWrite = undefined;
      throw new Error(reason);
    }
    this.writes.push({ owner, repo, data });
    this.content.set(`${owner}/${repo}`, {
      version: null,
      unexpected: null,
      ...data,
    });
  }

  async presignedUrl(owner: string, repo: string): Promise<string> {
    this.presignCalls.push({ owner, repo });
    if (this.failNextPresign !== undefined) {
      const reason = this.failNextPresign;
      this.failNextPresign = undefined;
      throw new Error(reason);
    }
    return `https://fake-bucket.s3.fake-region.amazonaws.com/version/${owner}/${repo}.json?X-Amz-Signature=fake`;
  }

  async read(owner: string, repo: string): Promise<StoredVersionMarker | null> {
    if (this.failNextRead !== undefined) {
      const reason = this.failNextRead;
      this.failNextRead = undefined;
      throw new Error(reason);
    }
    return this.content.get(`${owner}/${repo}`) ?? null;
  }
}

/**
 * A fake showcase file reader (P5-N056): `set` names one file at one
 * `owner/repo@sha:path`; a path never set is not found, as GitHub
 * would answer for a path outside the pull request's tree.
 */
export class FakeShowcaseFiles implements ShowcaseFileReader {
  readonly files = new Map<string, Buffer>();
  readonly statCalls: Array<{
    owner: string;
    repo: string;
    sha: string;
    path: string;
  }> = [];

  private key(owner: string, repo: string, sha: string, path: string): string {
    return `${owner}/${repo}@${sha}:${path}`;
  }

  set(
    owner: string,
    repo: string,
    sha: string,
    path: string,
    content: string | Buffer,
  ): void {
    this.files.set(
      this.key(owner, repo, sha, path),
      typeof content === "string" ? Buffer.from(content) : content,
    );
  }

  async statFile(
    owner: string,
    repo: string,
    sha: string,
    path: string,
  ): Promise<ShowcaseFileStat> {
    this.statCalls.push({ owner, repo, sha, path });
    const buf = this.files.get(this.key(owner, repo, sha, path));
    if (!buf) throw new ShowcaseFileNotFoundError(owner, repo, path, sha);
    return { size: buf.length };
  }

  async readFile(
    owner: string,
    repo: string,
    sha: string,
    path: string,
    maxBytes: number,
  ): Promise<Buffer> {
    const stat = await this.statFile(owner, repo, sha, path);
    if (stat.size > maxBytes) {
      throw new ShowcaseFileTooLargeError(path, stat.size, maxBytes);
    }
    return this.files.get(this.key(owner, repo, sha, path))!;
  }
}

export function validCookie(
  token = FAKE_VIEW_TOKEN,
  expiresAt = NOW_SECONDS + 3600,
): string {
  return `${VIEW_COOKIE_NAME}=${signViewCookie(token, expiresAt)}`;
}

export function viewEnv(): void {
  process.env.VIEW_TOKEN = FAKE_VIEW_TOKEN;
  process.env.MCP_AUTH_TOKEN = FAKE_MCP_TOKEN;
  process.env.MCP_PROJECT = "majodali/project-orchestrator";
}

/** The three headers every `/view` response carries (V11). Since D085
 * the policy allows one first-party script instead of none: no inline
 * script, and no third-party one. */
export function expectViewHeaders(res: Response): void {
  const csp = res.headers.get("Content-Security-Policy") ?? "";
  expect(csp).toContain("default-src 'none'");
  expect(csp).toContain("script-src 'self'");
  expect(csp).toContain("connect-src 'self'");
  expect(csp).toContain("frame-ancestors 'none'");
  expect(csp).not.toContain("unsafe-inline");
  expect(res.headers.get("Cache-Control")).toBe("no-store");
  expect(res.headers.get("Referrer-Policy")).toBe("no-referrer");
}

export function unescapeHtml(value: string): string {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");
}

export function textOf(html: string): string {
  return unescapeHtml(html.replace(/<[^>]*>/g, ""));
}

/** Every `href` on a page, unescaped. */
export function hrefs(html: string): string[] {
  return [...html.matchAll(/href="([^"]*)"/g)].map((m) => unescapeHtml(m[1]!));
}

/** The text inside the first element carrying `attribute`, or null. */
export function attributeText(html: string, attribute: string): string | null {
  const m = new RegExp(`<(\\w+)[^>]*\\b${attribute}\\b[^>]*>`).exec(html);
  if (!m) return null;
  const tag = m[1]!;
  const start = m.index + m[0].length;
  // Elements carrying these attributes nest no element of the same tag.
  const end = html.indexOf(`</${tag}>`, start);
  return textOf(html.slice(start, end));
}

const DOCUMENT_LINK = new RegExp(
  `^https://github\\.com/${OWNER}/${REPO}/blob/[0-9a-f]{40}/`,
);
const COMMIT_LINK = new RegExp(
  `^https://github\\.com/${OWNER}/${REPO}/commit/[0-9a-f]{7,40}$`,
);
/** A pull request link, which a task row may carry (`owner/repo#n`). */
const PULL_REQUEST_LINK =
  /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/;

/**
 * Walks a page's links (V10). A GitHub link is a document link pinned
 * to a full SHA, or the header's commit link. A link between pages
 * carries the received `ref` unchanged, or none when none was received.
 */
export function expectLinksPinned(
  html: string,
  receivedRef: string | undefined,
): { documentLinks: number; pageLinks: number } {
  let documentLinks = 0;
  let pageLinks = 0;
  for (const href of hrefs(html)) {
    if (href.startsWith("https://github.com/")) {
      if (href.includes("/commit/")) {
        expect(href).toMatch(COMMIT_LINK);
      } else if (href.includes("/pull/")) {
        expect(href).toMatch(PULL_REQUEST_LINK);
      } else {
        expect(href).toMatch(DOCUMENT_LINK);
        documentLinks += 1;
      }
      expect(href).not.toMatch(/\/(blob|tree)\/(main|master)\b/);
      continue;
    }
    expect(href.startsWith("/view")).toBe(true);
    const url = new URL(href, "https://view.example");
    expect(url.searchParams.get("ref") ?? undefined).toBe(receivedRef);
    pageLinks += 1;
  }
  return { documentLinks, pageLinks };
}

/** Every anchor on the page whose `href` points at github.com opens in
 * a new tab, with `rel` carrying `noopener` (node P5-N089, criterion
 * 1): asserts at least one such anchor exists, so a page carrying none
 * cannot pass this check vacuously. */
export function expectGithubLinksOpenInNewTab(html: string): void {
  const anchors = [
    ...html.matchAll(/<a\s[^>]*href="https:\/\/github\.com\/[^"]*"[^>]*>/g),
  ].map((m) => m[0]);
  expect(anchors.length).toBeGreaterThan(0);
  for (const anchor of anchors) {
    expect(anchor).toContain('target="_blank"');
    expect(anchor).toMatch(/rel="[^"]*\bnoopener\b[^"]*"/);
  }
}

/** The page carries a viewport meta tag, no inline or third-party
 * script (D085: at most the view's own `/view/app.js`, with no body of
 * its own), and no style sets a width above 360 CSS pixels (V12). */
export function expectPhoneWidth(html: string): void {
  expect(html).toContain(
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
  );
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    expect(m[2]!.trim()).toBe("");
    expect(m[1]!).toMatch(/\ssrc="\/view\/app\.js"(\s|$)/);
  }
  expect(html).not.toMatch(/\son[a-z]+=/i);
  const styles = [...html.matchAll(/<style>([\s\S]*?)<\/style>/g)].map(
    (m) => m[1]!,
  );
  const inline = [...html.matchAll(/style="([^"]*)"/g)].map((m) => m[1]!);
  for (const css of [...styles, ...inline]) {
    for (const m of css.matchAll(
      /(?:^|[;{\s])((?:min-|max-)?width)\s*:\s*([^;}]+)/g,
    )) {
      const value = m[2]!.trim();
      const px = /^([0-9.]+)px$/.exec(value);
      if (px) {
        expect(Number(px[1])).toBeLessThanOrEqual(360);
      } else {
        expect(value).toMatch(/^(100%|auto)$/);
      }
    }
  }
}
