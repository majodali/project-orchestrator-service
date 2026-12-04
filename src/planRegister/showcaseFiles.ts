/**
 * Reads a showcase entry's raw bytes from GitHub (P5-N056): the node
 * panel and a decision's context link to a task's showcase, and this
 * is what the view's showcase route reads the bytes through, at the
 * task's own commit. Also answers whether a path is a file at all,
 * without downloading it, for `task_close`'s refusal of a path that is
 * not in the pull request's tree at its head (criterion 1) and for the
 * view's own 404 on a path no showcase entry's folder covers.
 *
 * Deliberately separate from `registerFetcher.ts`'s `CommitReader`:
 * that interface decodes every file as UTF-8 text, which would corrupt
 * a picture or any other binary showcase entry. This reads raw bytes,
 * never decoding them, and takes the repository on every call rather
 * than fixing it at construction, since a task's showcase lives in
 * whichever repository its pull request opened in — not necessarily
 * the one this reader was first built for (the same reason
 * `PullRequests.get`/`merge` parse `owner/repo` from the ref they are
 * given, in pullRequests.ts).
 */

const GITHUB_API_BASE = "https://api.github.com";
const USER_AGENT = "project-orchestrator-service";
const RAW_MEDIA_TYPE = "application/vnd.github.raw+json";

/** The size bound the view serves a showcase entry under (P5-N056,
 * criterion 2): named here once, so the route that serves bytes and
 * the pull request that introduces it name the same number. */
export const SHOWCASE_MAX_BYTES = 5 * 1024 * 1024;

/** `path` is not a file in `owner/repo` at `sha`: absent, or a
 * directory, a symlink or a submodule. Never thrown for a size reason
 * alone — `ShowcaseFileTooLargeError` is. */
export class ShowcaseFileNotFoundError extends Error {
  readonly owner: string;
  readonly repo: string;
  readonly path: string;
  readonly sha: string;

  constructor(owner: string, repo: string, path: string, sha: string) {
    super(
      `${path} is not a file in ${owner}/${repo}'s tree at ${sha.slice(0, 7)}`,
    );
    this.name = "ShowcaseFileNotFoundError";
    this.owner = owner;
    this.repo = repo;
    this.path = path;
    this.sha = sha;
  }
}

/** `path` is a file, but above the bound a caller named. Thrown before
 * any byte of it is downloaded: `size` comes from GitHub's own content
 * listing, read without the raw media type. */
export class ShowcaseFileTooLargeError extends Error {
  readonly path: string;
  readonly size: number;
  readonly maxBytes: number;

  constructor(path: string, size: number, maxBytes: number) {
    super(`${path} is ${size} bytes, over the ${maxBytes}-byte showcase bound`);
    this.name = "ShowcaseFileTooLargeError";
    this.path = path;
    this.size = size;
    this.maxBytes = maxBytes;
  }
}

export class ShowcaseFileFetchError extends Error {
  readonly status: number;
  readonly body: string;

  constructor(message: string, status: number, body: string) {
    super(message);
    this.name = "ShowcaseFileFetchError";
    this.status = status;
    this.body = body;
  }
}

export interface ShowcaseFileStat {
  size: number;
}

export interface ShowcaseFileReader {
  /** Whether `path` is a file (not a directory, symlink or submodule)
   * in `owner/repo` at `sha`, and its size, without downloading it.
   * Throws `ShowcaseFileNotFoundError` when it is not. */
  statFile(
    owner: string,
    repo: string,
    sha: string,
    path: string,
  ): Promise<ShowcaseFileStat>;
  /** `path`'s raw bytes in `owner/repo` at `sha`, never decoded.
   * Throws `ShowcaseFileNotFoundError` or, above `maxBytes`,
   * `ShowcaseFileTooLargeError` — before downloading the content. */
  readFile(
    owner: string,
    repo: string,
    sha: string,
    path: string,
    maxBytes: number,
  ): Promise<Buffer>;
}

async function safeText(res: Response): Promise<string> {
  try {
    return (await res.text()).slice(0, 500);
  } catch {
    return "";
  }
}

export class GithubAppShowcaseFiles implements ShowcaseFileReader {
  private readonly tokenFor: (owner: string, repo: string) => Promise<string>;
  private readonly fetchImpl: typeof fetch;

  constructor(
    tokenFor: (owner: string, repo: string) => Promise<string>,
    fetchImpl: typeof fetch = fetch,
  ) {
    this.tokenFor = tokenFor;
    this.fetchImpl = fetchImpl;
  }

  private async headers(
    owner: string,
    repo: string,
    accept: string,
  ): Promise<Record<string, string>> {
    const token = await this.tokenFor(owner, repo);
    return {
      Authorization: `Bearer ${token}`,
      Accept: accept,
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": USER_AGENT,
    };
  }

  async statFile(
    owner: string,
    repo: string,
    sha: string,
    path: string,
  ): Promise<ShowcaseFileStat> {
    const headers = await this.headers(
      owner,
      repo,
      "application/vnd.github+json",
    );
    const res = await this.fetchImpl(
      `${GITHUB_API_BASE}/repos/${owner}/${repo}/contents/${path}?ref=${encodeURIComponent(sha)}`,
      { headers },
    );
    if (res.status === 404) {
      throw new ShowcaseFileNotFoundError(owner, repo, path, sha);
    }
    if (!res.ok) {
      throw new ShowcaseFileFetchError(
        `could not read ${path} at ${sha} from ${owner}/${repo}`,
        res.status,
        await safeText(res),
      );
    }
    const body = (await res.json()) as
      { type: string; size: number } | unknown[];
    if (Array.isArray(body) || body.type !== "file") {
      throw new ShowcaseFileNotFoundError(owner, repo, path, sha);
    }
    return { size: body.size };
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
    const headers = await this.headers(owner, repo, RAW_MEDIA_TYPE);
    const res = await this.fetchImpl(
      `${GITHUB_API_BASE}/repos/${owner}/${repo}/contents/${path}?ref=${encodeURIComponent(sha)}`,
      { headers },
    );
    if (!res.ok) {
      throw new ShowcaseFileFetchError(
        `could not read the raw content of ${path} at ${sha} from ${owner}/${repo}`,
        res.status,
        await safeText(res),
      );
    }
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.length > maxBytes) {
      throw new ShowcaseFileTooLargeError(path, bytes.length, maxBytes);
    }
    return bytes;
  }
}
