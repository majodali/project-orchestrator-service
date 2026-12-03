/**
 * The GitHub fetch boundary for `plan_read` (chunk 1 child C, node
 * P2-N009). `RegisterFetcher` is the injectable seam I5 requires: the
 * parser and the tool contract are tested against fixture content and
 * a stubbed implementation of this interface, never against real
 * GitHub credentials. `GithubAppRegisterFetcher` is the only
 * production implementation — there is no local-disk or
 * unauthenticated-URL fallback anywhere in `src/` (see this node's
 * task result for why).
 *
 * Every read resolves the requested (or default) ref to a commit SHA
 * first, then fetches file content pinned to that exact SHA — so the
 * SHA reported alongside an answer is always the commit the content
 * came from, never a separately-fetched, possibly-racing value.
 */

const GITHUB_API_BASE = "https://api.github.com";
const USER_AGENT = "project-orchestrator-service";
const DEFAULT_PATH = "docs/plan-register.md";

export interface FetchedRegister {
  content: string;
  /** The ref as requested, or the resolved default-branch name if none was given. */
  ref: string;
  /** The commit SHA `content` was read at (I5). */
  sha: string;
  /** ISO-8601 timestamp of when this fetch completed. */
  fetchedAt: string;
}

export interface RegisterFetcher {
  fetchPlanRegister(ref?: string): Promise<FetchedRegister>;
}

/** A ref resolved once to the commit every later read is pinned to. */
export interface ResolvedCommit {
  /** The ref as requested, or the default branch's name if none was given. */
  ref: string;
  /** The full 40-character commit SHA the ref resolved to. */
  sha: string;
}

/**
 * The read seam the web view uses (node P2-N021, task E1). It splits
 * what `fetchPlanRegister` does in one call into its two halves, so a
 * page can resolve its ref once and then read every file at that one
 * SHA (the specification of P2-N003, "How a page resolves its
 * commit"). `readFileAtSha` takes a full SHA only and refuses anything
 * else, so no caller can read a file by branch name through it.
 */
export interface CommitReader {
  /** The repository read, for links to GitHub's file and commit views. */
  readonly owner: string;
  readonly repo: string;
  resolveRef(ref?: string): Promise<ResolvedCommit>;
  readFileAtSha(sha: string, path: string): Promise<string>;
}

/** A full, lower-case, 40-character commit SHA. */
export const FULL_SHA = /^[0-9a-f]{40}$/;

export class GithubFetchError extends Error {
  readonly status: number;
  readonly body: string;

  constructor(message: string, status: number, body: string) {
    super(message);
    this.name = "GithubFetchError";
    this.status = status;
    this.body = body;
  }
}

/**
 * GitHub's REST documentation for "Get repository content"
 * (https://docs.github.com/en/rest/repos/contents, API version
 * 2022-11-28, read 2026-10-30) sets three size bands for a file:
 *
 *   - 1 MB or smaller: "All features of this endpoint are supported."
 *   - Between 1 and 100 MB: "Only the raw or object custom media types
 *     are supported." With the object media type, "the content field
 *     will be an empty string and the encoding field will be "none"".
 *     "To get the contents of these larger files, use the raw media
 *     type."
 *   - Greater than 100 MB: "This endpoint is not supported."
 *
 * So a file above 1 MB comes back with `encoding: "none"` and no
 * content. The fetcher then reads it again at the same SHA with the raw
 * media type, in full, and checks the byte count against the `size`
 * the first answer gave. A file above 100 MB, or a raw read whose
 * length differs from that size, is refused by `FileTooLargeError`,
 * which names the file and its size. A file is never read as empty
 * (the specification of P2-N003, criterion V5).
 */
export const CONTENTS_BASE64_LIMIT_BYTES = 1024 * 1024;
export const CONTENTS_ENDPOINT_LIMIT_BYTES = 100 * 1024 * 1024;
const RAW_MEDIA_TYPE = "application/vnd.github.raw+json";

/** A file the contents endpoint cannot return in full: refused by name
 * and size, never read as empty. */
export class FileTooLargeError extends Error {
  readonly path: string;
  readonly sha: string;
  /** The file's size in bytes, as the contents endpoint reported it. */
  readonly size: number;
  /** Why the file is refused. */
  readonly reason: string;

  constructor(path: string, sha: string, size: number, reason: string) {
    super(`${path} at ${sha} is ${size} bytes: ${reason}`);
    this.name = "FileTooLargeError";
    this.path = path;
    this.sha = sha;
    this.size = size;
    this.reason = reason;
  }
}

/** One conditional-GET cache entry (node P2-N179, criterion 2): the
 * ETag a prior 200 answered, and that answer's body — reused on a
 * later 304, which GitHub does not count against the installation's
 * rate limit. Keyed by the exact URL, so a different ref or repository
 * never collides with another's entry. */
interface ConditionalEntry {
  etag: string;
  bodyText: string;
}

/** A GET response read either fresh or, on a 304, from the entry a
 * prior call cached (node P2-N179, criterion 2). `ok`/`status` reflect
 * the *logical* answer: a 304 reusing a cached 200 reports `ok: true`,
 * `status: 200`, never 304, so a caller never has to know the cache was
 * involved. */
interface ConditionalResult {
  ok: boolean;
  status: number;
  bodyText: string;
}

/** At most this many entries of each bounded, per-instance cache below
 * before the oldest are dropped — the same bound `commitChecks.ts`'s
 * `finished` cache uses, so neither grows without limit across a warm
 * container's life. */
const CACHE_LIMIT = 200;

export class GithubAppRegisterFetcher implements RegisterFetcher, CommitReader {
  readonly owner: string;
  readonly repo: string;
  private readonly getInstallationToken: () => Promise<string>;
  private readonly fetchImpl: typeof fetch;
  private readonly path: string;

  /** The default-branch and ref-to-commit answers' ETags (node
   * P2-N179, criterion 2, "conditional requests with ETags"): each
   * read's URL is already unique per ref, so one map covers both. */
  private readonly conditional = new Map<string, ConditionalEntry>();

  /** A file's content at one commit, by `owner/repo/sha/path`: never
   * invalidated, because content pinned to a commit SHA never changes
   * (node P2-N179, criterion 2, "one resolution ... for an
   * invocation" — the fire, merge-watch and triager checks that run
   * after a write otherwise each re-read the same state file and
   * settings file at the same just-written commit). */
  private readonly contentBySha = new Map<string, string>();

  constructor(
    owner: string,
    repo: string,
    getInstallationToken: () => Promise<string>,
    fetchImpl: typeof fetch = fetch,
    path: string = DEFAULT_PATH,
  ) {
    this.owner = owner;
    this.repo = repo;
    this.getInstallationToken = getInstallationToken;
    this.fetchImpl = fetchImpl;
    this.path = path;
  }

  /** `GET url` with headers, conditional on a prior answer's ETag when
   * this instance has one cached for `url`: a 304 answers the cached
   * body without costing the installation's rate limit; a 200
   * refreshes the cached ETag and body. Never thrown from here: the
   * caller reads `ok`/`status` exactly as it would a raw `Response`. */
  private async conditionalGet(
    url: string,
    headers: Record<string, string>,
  ): Promise<ConditionalResult> {
    const cached = this.conditional.get(url);
    const withEtag = cached
      ? { ...headers, "If-None-Match": cached.etag }
      : headers;
    const res = await this.fetchImpl(url, { headers: withEtag });
    if (res.status === 304 && cached) {
      return { ok: true, status: 200, bodyText: cached.bodyText };
    }
    const etag = safeHeader(res, "etag");
    const bodyText = await fullText(res);
    if (res.ok && etag !== null) {
      if (this.conditional.size >= CACHE_LIMIT) this.conditional.clear();
      this.conditional.set(url, { etag, bodyText });
    }
    return { ok: res.ok, status: res.status, bodyText };
  }

  async fetchPlanRegister(ref?: string): Promise<FetchedRegister> {
    const headers = await this.requestHeaders();

    const requestedRef = ref ?? (await this.fetchDefaultBranch(headers));
    const sha = await this.resolveCommitSha(requestedRef, headers);
    const content = await this.fetchFileAtSha(sha, headers);

    return {
      content,
      ref: requestedRef,
      sha,
      fetchedAt: new Date().toISOString(),
    };
  }

  async resolveRef(ref?: string): Promise<ResolvedCommit> {
    const headers = await this.requestHeaders();
    const requestedRef = ref ?? (await this.fetchDefaultBranch(headers));
    const sha = await this.resolveCommitSha(requestedRef, headers);
    if (!FULL_SHA.test(sha)) {
      throw new GithubFetchError(
        `ref ${JSON.stringify(requestedRef)} resolved to ${JSON.stringify(sha)}, not a full commit SHA`,
        502,
        "",
      );
    }
    return { ref: requestedRef, sha };
  }

  async readFileAtSha(sha: string, path: string): Promise<string> {
    if (!FULL_SHA.test(sha)) {
      // A branch or tag name here would let a page mix two commits.
      throw new Error(
        `readFileAtSha needs a full 40-character commit SHA, got ${JSON.stringify(sha)}`,
      );
    }
    const headers = await this.requestHeaders();
    return this.fetchPathAtSha(path, sha, headers);
  }

  private async requestHeaders(): Promise<Record<string, string>> {
    const token = await this.getInstallationToken();
    return {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": USER_AGENT,
    };
  }

  private async fetchDefaultBranch(
    headers: Record<string, string>,
  ): Promise<string> {
    const url = `${GITHUB_API_BASE}/repos/${this.owner}/${this.repo}`;
    const res = await this.conditionalGet(url, headers);
    if (!res.ok) {
      throw new GithubFetchError(
        `could not resolve ${this.owner}/${this.repo}'s default branch`,
        res.status,
        res.bodyText.slice(0, 500),
      );
    }
    const body = JSON.parse(res.bodyText) as { default_branch: string };
    return body.default_branch;
  }

  private async resolveCommitSha(
    ref: string,
    headers: Record<string, string>,
  ): Promise<string> {
    const url = `${GITHUB_API_BASE}/repos/${this.owner}/${this.repo}/commits/${encodeURIComponent(ref)}`;
    const res = await this.conditionalGet(url, headers);
    if (!res.ok) {
      throw new GithubFetchError(
        `could not resolve ref ${JSON.stringify(ref)} to a commit on ${this.owner}/${this.repo}`,
        res.status,
        res.bodyText.slice(0, 500),
      );
    }
    const body = JSON.parse(res.bodyText) as { sha: string };
    return body.sha;
  }

  private async fetchFileAtSha(
    sha: string,
    headers: Record<string, string>,
  ): Promise<string> {
    return this.fetchPathAtSha(this.path, sha, headers);
  }

  private async fetchPathAtSha(
    path: string,
    sha: string,
    headers: Record<string, string>,
  ): Promise<string> {
    // Content at one commit SHA never changes, so a second read of the
    // same file at the same commit — the fire, merge-watch and
    // triager checks that run right after the write which produced
    // this very commit each read the state file and the settings file
    // at it again — costs no GitHub call at all (node P2-N179,
    // criterion 2).
    const contentKey = `${this.owner}/${this.repo}/${sha}/${path}`;
    const cachedContent = this.contentBySha.get(contentKey);
    if (cachedContent !== undefined) return cachedContent;

    const res = await this.fetchImpl(
      `${GITHUB_API_BASE}/repos/${this.owner}/${this.repo}/contents/${path}?ref=${encodeURIComponent(sha)}`,
      { headers },
    );
    if (!res.ok) {
      throw new GithubFetchError(
        `could not fetch ${path} at ${sha} from ${this.owner}/${this.repo}`,
        res.status,
        await safeText(res),
      );
    }
    const body = (await res.json()) as {
      content: string;
      encoding: string;
      size?: number;
    };
    const size = typeof body.size === "number" ? body.size : undefined;
    let content: string;
    if (
      body.encoding === "none" ||
      (body.encoding === "base64" && body.content === "" && (size ?? 0) > 0)
    ) {
      // Above the base64 limit: read the raw bytes instead (V5).
      content = await this.fetchRawAtSha(path, sha, size, headers);
    } else if (body.encoding !== "base64") {
      throw new GithubFetchError(
        `unexpected content encoding ${JSON.stringify(body.encoding)} for ${path} at ${sha}`,
        res.status,
        "",
      );
    } else {
      content = Buffer.from(body.content, "base64").toString("utf-8");
    }
    if (this.contentBySha.size >= CACHE_LIMIT) this.contentBySha.clear();
    this.contentBySha.set(contentKey, content);
    return content;
  }

  /** Reads a file above the base64 limit with the raw media type, in
   * full, or refuses it by name and size (V5). */
  private async fetchRawAtSha(
    path: string,
    sha: string,
    size: number | undefined,
    headers: Record<string, string>,
  ): Promise<string> {
    if (size === undefined) {
      throw new GithubFetchError(
        `${path} at ${sha} came back without content or a size`,
        502,
        "",
      );
    }
    if (size > CONTENTS_ENDPOINT_LIMIT_BYTES) {
      throw new FileTooLargeError(
        path,
        sha,
        size,
        `above the ${CONTENTS_ENDPOINT_LIMIT_BYTES}-byte limit of GitHub's contents endpoint`,
      );
    }
    const res = await this.fetchImpl(
      `${GITHUB_API_BASE}/repos/${this.owner}/${this.repo}/contents/${path}?ref=${encodeURIComponent(sha)}`,
      { headers: { ...headers, Accept: RAW_MEDIA_TYPE } },
    );
    if (!res.ok) {
      throw new GithubFetchError(
        `could not fetch the raw content of ${path} at ${sha} from ${this.owner}/${this.repo}`,
        res.status,
        await safeText(res),
      );
    }
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.length !== size) {
      throw new FileTooLargeError(
        path,
        sha,
        size,
        `the raw read returned ${bytes.length} bytes, so the file was not read in full`,
      );
    }
    return bytes.toString("utf-8");
  }
}

async function safeText(res: Response): Promise<string> {
  try {
    return (await res.text()).slice(0, 500);
  } catch {
    return "";
  }
}

/** The full body text, never truncated: `safeText` above bounds an
 * error body for a message; a conditional-GET cache entry (node
 * P2-N179) needs the real content it may later answer from, on a 304,
 * in place of asking GitHub again. */
async function fullText(res: Response): Promise<string> {
  try {
    return await res.text();
  } catch {
    return "";
  }
}

/** A header read defensively: a test's bare mock `Response` may carry
 * no `headers` at all. */
function safeHeader(res: Response, name: string): string | null {
  try {
    return res.headers?.get?.(name) ?? null;
  } catch {
    return null;
  }
}
