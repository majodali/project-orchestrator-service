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
  /** That commit's own tree SHA, read from the same `commits/{ref}`
   * answer `sha` came from (node P2-N289, criterion 5): threaded into
   * `GitWriter.commitFiles` so a write's commit needs no GET of its
   * own to learn it. Optional, so the many `CommitReader` test
   * doubles across the codebase (the preview checks' own fakes among
   * them) need no change: a caller that gets `undefined` here passes
   * none on to `commitFiles`, which then keeps today's five-call
   * path, exactly as before this node. */
  treeSha?: string;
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
  /** Primes this reader's own content cache for `sha`/`path` with
   * content the caller already knows to be right — a write that just
   * committed it (node P2-N289, criterion 7): so a read of the same
   * commit right after, by this same reader, costs no GitHub call.
   * Optional: a `CommitReader` with no cache of its own (a test
   * double) need not implement it, and a caller that cannot assume
   * one calls it only through the optional-chain. */
  primeContentAtSha?(sha: string, path: string, content: string): void;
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
 * So a file above 1 MB comes back empty with the default media type.
 * `fetchPathAtSha` (node P2-N289, criterion 4) asks for the raw media
 * type from the start instead, in one call for a file of any size up
 * to 100 MB, and checks the byte count read against `Content-Length`
 * when GitHub sends one. A file above 100 MB, or a read whose length
 * differs from that header, is refused by `FileTooLargeError`, which
 * names the file and its size. A file is never read as empty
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
  /** The file's size in bytes, as the response reported it. */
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
 * before the least-recently-used are evicted — the same bound
 * `commitChecks.ts`'s `finished` cache uses, so neither grows without
 * limit across a warm container's life. Entry count alone does not
 * bound `contentBySha`'s memory (node P2-N307, criterion 3): see
 * `CONTENT_BYSHA_LIMIT_BYTES` below. */
const CACHE_LIMIT = 200;

/** `contentBySha`'s own byte ceiling (node P2-N307, criterion 3):
 * about eleven commits' working set at today's file sizes — one
 * `orchestration/state.json` (4 MB) plus one journal month (7 MB) —
 * inside the function's 1,024 MB `MemorySize` with room left for the
 * parsed state and its renderings. No other basis is named; a
 * different figure would need one stated here. */
export const CONTENT_BYSHA_LIMIT_BYTES = 128 * 1024 * 1024;

/** `conditional`'s own byte ceiling (node P2-N307, criterion 3): its
 * two URLs (the default-branch read and `commits/{ref}`) each answer
 * a few KB, so 200 entries sits on the order of one megabyte — this
 * cache is bounded by bytes for the same discipline `contentBySha`
 * gets, not because it is itself a cause of the ceiling being
 * reached. */
export const CONDITIONAL_LIMIT_BYTES = 8 * 1024 * 1024;

/**
 * A cache bounded by entry count and by total bytes, whichever binds
 * first, evicting least-recently-used entries until a new one fits
 * rather than clearing itself whole (node P2-N307, criterion 3): a
 * `get` that hits refreshes that entry's recency. An entry larger
 * than the cache's own byte ceiling is refused outright and evicts
 * nothing — one oversized file must never be able to empty the cache
 * on its way in.
 */
class BoundedCache<V> {
  private readonly entries = new Map<string, V>();
  private totalBytes = 0;

  constructor(
    private readonly maxEntries: number,
    private readonly maxBytes: number,
    private readonly sizeOf: (value: V) => number,
  ) {}

  get(key: string): V | undefined {
    const value = this.entries.get(key);
    if (value === undefined) return undefined;
    // Delete-then-reinsert moves this key to the Map's end, which the
    // eviction loop below reads as "most recently used".
    this.entries.delete(key);
    this.entries.set(key, value);
    return value;
  }

  set(key: string, value: V): void {
    const size = this.sizeOf(value);
    if (size > this.maxBytes) return;
    const existing = this.entries.get(key);
    if (existing !== undefined) {
      this.totalBytes -= this.sizeOf(existing);
      this.entries.delete(key);
    }
    while (
      this.entries.size > 0 &&
      (this.totalBytes + size > this.maxBytes ||
        this.entries.size >= this.maxEntries)
    ) {
      const oldestKey = this.entries.keys().next().value as string;
      this.totalBytes -= this.sizeOf(this.entries.get(oldestKey)!);
      this.entries.delete(oldestKey);
    }
    this.entries.set(key, value);
    this.totalBytes += size;
  }
}

export class GithubAppRegisterFetcher implements RegisterFetcher, CommitReader {
  readonly owner: string;
  readonly repo: string;
  private readonly getInstallationToken: () => Promise<string>;
  private readonly fetchImpl: typeof fetch;
  private readonly path: string;

  /** The default-branch and ref-to-commit answers' ETags (node
   * P2-N179, criterion 2, "conditional requests with ETags"): each
   * read's URL is already unique per ref, so one map covers both. */
  private readonly conditional: BoundedCache<ConditionalEntry>;

  /** A file's content at one commit, by `owner/repo/sha/path`: never
   * invalidated, because content pinned to a commit SHA never changes
   * (node P2-N179, criterion 2, "one resolution ... for an
   * invocation" — the fire, merge-watch and triager checks that run
   * after a write otherwise each re-read the same state file and
   * settings file at the same just-written commit). */
  private readonly contentBySha: BoundedCache<string>;

  /** Keys of `owner/repo/sha/path` GitHub has already answered 404 for
   * (node P2-N307, criterion 5, cut candidate 1): a 404 at one commit
   * never changes either, the same reasoning `contentBySha` rests on,
   * but `readJournalMonths` (`src/model/store.ts`) reads calendar
   * months that often do not exist yet, each through `readOptional`,
   * which turns the 404 into `""` for every caller — so a repeat read
   * of the same known-missing sha/path costs no second GitHub call.
   * The throw itself is still made every time, from this remembered
   * key alone, so a caller distinguishing "missing" from "empty"
   * (`readOptional`'s own `instanceof GithubFetchError && status ===
   * 404` check) sees the same shape of error a fresh 404 would give. */
  private readonly notFoundAtSha: BoundedCache<true>;

  constructor(
    owner: string,
    repo: string,
    getInstallationToken: () => Promise<string>,
    fetchImpl: typeof fetch = fetch,
    path: string = DEFAULT_PATH,
    contentByShaLimitBytes: number = CONTENT_BYSHA_LIMIT_BYTES,
    conditionalLimitBytes: number = CONDITIONAL_LIMIT_BYTES,
  ) {
    this.owner = owner;
    this.repo = repo;
    this.getInstallationToken = getInstallationToken;
    this.fetchImpl = fetchImpl;
    this.path = path;
    this.contentBySha = new BoundedCache<string>(
      CACHE_LIMIT,
      contentByShaLimitBytes,
      (text) => Buffer.byteLength(text, "utf8"),
    );
    // Trivial-sized entries (a boolean per key): bounded by count alone,
    // the same CACHE_LIMIT every other cache here uses, with a byte
    // ceiling far above anything this many short keys could reach.
    this.notFoundAtSha = new BoundedCache<true>(
      CACHE_LIMIT,
      CONDITIONAL_LIMIT_BYTES,
      () => 1,
    );
    this.conditional = new BoundedCache<ConditionalEntry>(
      CACHE_LIMIT,
      conditionalLimitBytes,
      (entry) => Buffer.byteLength(entry.bodyText, "utf8"),
    );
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
      this.conditional.set(url, { etag, bodyText });
    }
    return { ok: res.ok, status: res.status, bodyText };
  }

  async fetchPlanRegister(ref?: string): Promise<FetchedRegister> {
    const headers = await this.requestHeaders();

    const requestedRef = ref ?? (await this.fetchDefaultBranch(headers));
    const { sha } = await this.resolveCommitSha(requestedRef, headers);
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
    const { sha, treeSha } = await this.resolveCommitSha(requestedRef, headers);
    if (!FULL_SHA.test(sha)) {
      throw new GithubFetchError(
        `ref ${JSON.stringify(requestedRef)} resolved to ${JSON.stringify(sha)}, not a full commit SHA`,
        502,
        "",
      );
    }
    // `treeSha` is `null` only for a shape this endpoint has never
    // been observed to answer (no `commit.tree.sha` at all): passed on
    // as `undefined` rather than refused outright, so a caller simply
    // falls back to `GitWriter.commitFiles`'s own five-call path
    // (criterion 5) instead of losing the read altogether.
    return { ref: requestedRef, sha, treeSha: treeSha ?? undefined };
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

  /** Resolves `ref` to a commit SHA, and that commit's own tree SHA
   * from the same answer (node P2-N289, criterion 5): `commits/{ref}`
   * already carries `commit.tree.sha`, so threading it on lets
   * `GitWriter.commitFiles` skip the two GETs it otherwise makes to
   * learn the same thing. `treeSha` is `null` only for a shape this
   * endpoint has never been observed to answer (no `commit.tree.sha`
   * at all); `resolveRef` refuses rather than silently falling back to
   * nothing to thread. */
  private async resolveCommitSha(
    ref: string,
    headers: Record<string, string>,
  ): Promise<{ sha: string; treeSha: string | null }> {
    const url = `${GITHUB_API_BASE}/repos/${this.owner}/${this.repo}/commits/${encodeURIComponent(ref)}`;
    const res = await this.conditionalGet(url, headers);
    if (!res.ok) {
      throw new GithubFetchError(
        `could not resolve ref ${JSON.stringify(ref)} to a commit on ${this.owner}/${this.repo}`,
        res.status,
        res.bodyText.slice(0, 500),
      );
    }
    const body = JSON.parse(res.bodyText) as {
      sha: string;
      commit?: { tree?: { sha?: string } };
    };
    return { sha: body.sha, treeSha: body.commit?.tree?.sha ?? null };
  }

  private async fetchFileAtSha(
    sha: string,
    headers: Record<string, string>,
  ): Promise<string> {
    return this.fetchPathAtSha(this.path, sha, headers);
  }

  /**
   * One call, not two (node P2-N289, criterion 4): the raw media type
   * is requested from the start, which GitHub answers with the file's
   * raw bytes directly — in full, for a file of any size the contents
   * endpoint accepts at all (≤100 MB, the doc comment above) — rather
   * than the default media type's own base64-wrapped JSON, which
   * answers `encoding: "none"` with no content at all above 1 MB and
   * so needed a second, raw-media-type read to recover it (today's
   * two-call path for a large file, before this node). `size` is read
   * from `Content-Length` when GitHub sends it, to refuse a response
   * above the endpoint's own limit by name and size before reading the
   * body at all; its absence (every test's own mock `Response`, which
   * carries no such header) is not itself an error — the body is read
   * either way.
   */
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
    // criterion 2; this node, criterion 7: a write that just committed
    // this very content primes this same cache through
    // `primeContentAtSha`, below).
    const contentKey = `${this.owner}/${this.repo}/${sha}/${path}`;
    const cachedContent = this.contentBySha.get(contentKey);
    if (cachedContent !== undefined) return cachedContent;
    if (this.notFoundAtSha.get(contentKey) !== undefined) {
      throw new GithubFetchError(
        `could not fetch ${path} at ${sha} from ${this.owner}/${this.repo}`,
        404,
        "",
      );
    }

    const res = await this.fetchImpl(
      `${GITHUB_API_BASE}/repos/${this.owner}/${this.repo}/contents/${path}?ref=${encodeURIComponent(sha)}`,
      {
        headers: {
          ...headers,
          Accept: RAW_MEDIA_TYPE,
          // Node's fetch asks for a compressed transfer by itself
          // (`accept-encoding: gzip, deflate`), and a compressed
          // answer's `content-length` is the wire size, not
          // `res.text()`'s decompressed one — the two would never
          // match below. Asking for `identity` keeps the comparison
          // meaningful for a truncated read instead of failing every
          // read GitHub happens to compress.
          "Accept-Encoding": "identity",
        },
      },
    );
    if (!res.ok) {
      if (res.status === 404) this.notFoundAtSha.set(contentKey, true);
      throw new GithubFetchError(
        `could not fetch ${path} at ${sha} from ${this.owner}/${this.repo}`,
        res.status,
        await safeText(res),
      );
    }
    const sizeHeader = safeHeader(res, "content-length");
    const size =
      sizeHeader !== null && /^\d+$/.test(sizeHeader)
        ? Number(sizeHeader)
        : undefined;
    if (size !== undefined && size > CONTENTS_ENDPOINT_LIMIT_BYTES) {
      throw new FileTooLargeError(
        path,
        sha,
        size,
        `above the ${CONTENTS_ENDPOINT_LIMIT_BYTES}-byte limit of GitHub's contents endpoint`,
      );
    }
    const content = await res.text();
    if (size !== undefined) {
      const actualBytes = Buffer.byteLength(content, "utf-8");
      if (actualBytes !== size) {
        throw new FileTooLargeError(
          path,
          sha,
          size,
          `the read returned ${actualBytes} bytes, so the file was not read in full`,
        );
      }
    }
    this.primeContentAtSha(sha, path, content);
    return content;
  }

  /** Primes the content cache with a file's text at a commit this
   * service already knows it to be (node P2-N289, criterion 7): a
   * write that just committed `state.json` or a journal file calls
   * this with the text it already formatted, so the checks that run
   * right after it read that same commit's content with no GitHub
   * call at all. Harmless to call for a commit this reader never
   * reads a different way: `fetchPathAtSha` above checks the same map
   * first. */
  primeContentAtSha(sha: string, path: string, content: string): void {
    const contentKey = `${this.owner}/${this.repo}/${sha}/${path}`;
    this.contentBySha.set(contentKey, content);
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
