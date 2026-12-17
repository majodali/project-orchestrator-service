/**
 * Production wiring for the clients `plan_read` and the state tools
 * use when no override is supplied (chunk 1 child C, node P2-N009;
 * reworked for several repositories at P2-N054, design 2). Kept
 * separate from src/planReadTool.ts so tool registration never has to
 * touch environment configuration at all: a server registers and
 * lists `plan_read` fine even before owner action O3 is done, and the
 * `GithubAppNotConfiguredError` below only surfaces when the tool is
 * actually called — never a startup crash.
 *
 * Each getter now takes the repository it is for and keys its cache
 * by `owner/repo`: a call for a repository not seen before builds
 * that repository's client, resolving which installation backs it
 * through the App itself (src/planRegister/githubAppAuth.ts) rather
 * than a configured `GITHUB_APP_INSTALLATION_ID` — so a repository
 * new to a project needs no deploy. A repository the App is not
 * installed on fails only its own calls (`GithubAppInstallationNotFoundError`);
 * every cache here is a plain `Map`, naturally bounded by the small
 * number of repositories a deployment actually serves.
 */

import { loadGithubAppConfig } from "../githubAppConfig.js";
import {
  createRepoInstallationTokenProvider,
  GithubAppInstallationNotFoundError,
} from "./githubAppAuth.js";
import type { InstallationTokenProvider } from "./githubAppAuth.js";
import { GithubAppCommitComparer } from "./commitCompare.js";
import type { CommitComparer } from "./commitCompare.js";
import { GithubAppGitWriter } from "./gitWriter.js";
import type { GitWriter } from "./gitWriter.js";
import { GithubAppCommitChecks } from "./commitChecks.js";
import type { CheckRunsReader, CommitChecks } from "./commitChecks.js";
import { GithubAppPullRequests } from "./pullRequests.js";
import type { PullRequests } from "./pullRequests.js";
import { GithubAppPullRequestDetails } from "./pullRequestDetails.js";
import type { PullRequestDetails } from "./pullRequestDetails.js";
import { GithubAppPreviewDispatch } from "./previewDispatch.js";
import type { PreviewDispatch } from "./previewDispatch.js";
import { GithubAppRerunFailedRun } from "./rerunFailedRun.js";
import type { RerunFailedRun } from "./rerunFailedRun.js";
import { GithubAppToolRun } from "./toolRunClient.js";
import type { ToolDispatch, ToolRunReader } from "./toolRunClient.js";
import type { ToolReportReader } from "../toolRun/report.js";
import { GithubAppRegisterFetcher } from "./registerFetcher.js";
import type { CommitReader, RegisterFetcher } from "./registerFetcher.js";
import { GithubAppShowcaseFiles } from "./showcaseFiles.js";
import type { ShowcaseFileReader } from "./showcaseFiles.js";
import {
  GithubRateLimitTracker,
  wrapFetchWithRateLimit,
} from "./githubRateLimit.js";
import type { RateLimitSnapshot } from "./githubRateLimit.js";

export { GithubAppInstallationNotFoundError };

/** The share of GitHub's hourly allowance below which the after-commit
 * checks and the view's background reads are skipped first (node
 * P2-N179, criterion 3): 10%, so roughly the installation's last 500
 * calls of a 5,000-per-hour budget stay reserved for the writes
 * themselves rather than the checks that follow them. */
export const LOW_ALLOWANCE_SHARE = 0.1;

/** The share of the allowance below which the web view answers a live
 * page's plan and pull-request check state from its last reading
 * instead of a fresh GitHub call (node P2-N294): a quarter, above
 * `LOW_ALLOWANCE_SHARE`'s tenth, so the view steps back before the
 * after-commit checks do (node P2-N179, criterion 3 — the view's
 * background reads go first). Read the same way, through
 * `isGithubAllowanceLow(VIEW_LOW_ALLOWANCE_SHARE)`. */
export const VIEW_LOW_ALLOWANCE_SHARE = 0.25;

/** One tracker for every call the clients below make (never the App-JWT
 * token-minting call of githubAppAuth.ts, a different bucket): a
 * module singleton, the same lifetime as the token and client caches
 * below (a warm Lambda container's, nothing this service depends on
 * surviving a cold start). */
const rateLimitTracker = new GithubRateLimitTracker();

/** The installation's rate limit as last seen on any call, without one
 * of its own (node P2-N179, criterion 5). */
export function getLastSeenGithubRateLimit(): RateLimitSnapshot | null {
  return rateLimitTracker.lastSeen();
}

/** The last-seen rate limit, serialized for the health and identity
 * answers (node P2-N179, criterion 5): `null` before any GitHub call
 * has answered with the headers. */
export function describeLastSeenGithubRateLimit(): {
  remaining: number;
  limit: number;
  resetAt: string;
} | null {
  const snapshot = getLastSeenGithubRateLimit();
  if (snapshot === null) return null;
  return {
    remaining: snapshot.remaining,
    limit: snapshot.limit,
    resetAt: snapshot.resetAt.toISOString(),
  };
}

/** Whether the last-seen remaining share is below `share` (default
 * `LOW_ALLOWANCE_SHARE`); false until a first reading exists. */
export function isGithubAllowanceLow(
  share: number = LOW_ALLOWANCE_SHARE,
): boolean {
  return rateLimitTracker.isLow(share);
}

/** The one fetch every resource client below is built with: it reads
 * every answer's rate-limit headers into `rateLimitTracker` and
 * refuses outright, with no network call, once a prior answer already
 * saw the limit exceeded and the reset time has not passed (node
 * P2-N179, criteria 3 and 4). */
const instrumentedFetch = wrapFetchWithRateLimit(fetch, rateLimitTracker);

/** Test-only: the module's own tracker, so a test can simulate a
 * reading (`record`) or an exhausted limit without a real GitHub call. */
export function githubRateLimitTrackerForTests(): GithubRateLimitTracker {
  return rateLimitTracker;
}

export class GithubAppNotConfiguredError extends Error {
  readonly missing: string[];

  constructor(missing: string[]) {
    super(
      `GitHub App is not configured (missing environment variable(s): ${missing.join(", ")}). ` +
        "Owner action O3 (create and install the GitHub App, store its private key) " +
        "has not been completed for this deployment yet.",
    );
    this.name = "GithubAppNotConfiguredError";
    this.missing = missing;
  }
}

function repoKey(owner: string, repo: string): string {
  return `${owner}/${repo}`;
}

// One token provider per repository, each resolving its own
// installation lazily on first use (githubAppAuth.ts). Repositories a
// deployment actually serves number in the single digits, so a plain
// Map needs no eviction policy.
const tokenProviders = new Map<string, InstallationTokenProvider>();

function sharedTokenProvider(
  owner: string,
  repo: string,
  config: { appId: string; privateKey: string },
): InstallationTokenProvider {
  const key = repoKey(owner, repo);
  let provider = tokenProviders.get(key);
  if (!provider) {
    provider = createRepoInstallationTokenProvider(config, owner, repo);
    tokenProviders.set(key, provider);
  }
  return provider;
}

const checksCache = new Map<string, GithubAppCommitChecks>();

/** The commit check reader for one repository: its own App token. Also
 * a `CheckRunsReader` (P2-N080, F8): the merge watch reads the same
 * cached, per-repository client through that additive interface. */
export function getDefaultCommitChecks(
  owner: string,
  repo: string,
  env: NodeJS.ProcessEnv = process.env,
): CommitChecks & CheckRunsReader {
  const key = repoKey(owner, repo);
  const cachedChecks = checksCache.get(key);
  if (cachedChecks) return cachedChecks;
  const result = loadGithubAppConfig(env);
  if (!result.ok) {
    throw new GithubAppNotConfiguredError(result.missing);
  }
  const checks = new GithubAppCommitChecks(
    sharedTokenProvider(owner, repo, result.config),
    instrumentedFetch,
  );
  checksCache.set(key, checks);
  return checks;
}

const pullRequestsCache = new Map<string, GithubAppPullRequests>();

/** The pull request client for one repository: its own App token. */
export function getDefaultPullRequests(
  owner: string,
  repo: string,
  env: NodeJS.ProcessEnv = process.env,
): PullRequests {
  const key = repoKey(owner, repo);
  const cachedPullRequests = pullRequestsCache.get(key);
  if (cachedPullRequests) return cachedPullRequests;
  const result = loadGithubAppConfig(env);
  if (!result.ok) {
    throw new GithubAppNotConfiguredError(result.missing);
  }
  const pullRequests = new GithubAppPullRequests(
    sharedTokenProvider(owner, repo, result.config),
    instrumentedFetch,
  );
  pullRequestsCache.set(key, pullRequests);
  return pullRequests;
}

const pullRequestDetailsCache = new Map<string, GithubAppPullRequestDetails>();

/** The pull request detail reader for one repository: its own App
 * token (P2-N087). */
export function getDefaultPullRequestDetails(
  owner: string,
  repo: string,
  env: NodeJS.ProcessEnv = process.env,
): PullRequestDetails {
  const key = repoKey(owner, repo);
  const cached = pullRequestDetailsCache.get(key);
  if (cached) return cached;
  const result = loadGithubAppConfig(env);
  if (!result.ok) {
    throw new GithubAppNotConfiguredError(result.missing);
  }
  const details = new GithubAppPullRequestDetails(
    sharedTokenProvider(owner, repo, result.config),
    instrumentedFetch,
  );
  pullRequestDetailsCache.set(key, details);
  return details;
}

const previewDispatchCache = new Map<string, GithubAppPreviewDispatch>();

/** The preview dispatcher for one repository: its own App token
 * (P2-N074). */
export function getDefaultPreviewDispatch(
  owner: string,
  repo: string,
  env: NodeJS.ProcessEnv = process.env,
): PreviewDispatch {
  const key = repoKey(owner, repo);
  const cached = previewDispatchCache.get(key);
  if (cached) return cached;
  const result = loadGithubAppConfig(env);
  if (!result.ok) {
    throw new GithubAppNotConfiguredError(result.missing);
  }
  const dispatch = new GithubAppPreviewDispatch(
    sharedTokenProvider(owner, repo, result.config),
    instrumentedFetch,
  );
  previewDispatchCache.set(key, dispatch);
  return dispatch;
}

const toolRunCache = new Map<string, GithubAppToolRun>();

/** The tool-run client for one repository: its own App token, the
 * same permission the preview dispatcher already needs (P6-N007,
 * child A2, D152). Dispatch and verdict reading share one client
 * and one cache entry, as `GithubAppCommitChecks` doubles as a
 * `CheckRunsReader`. */
export function getDefaultToolRun(
  owner: string,
  repo: string,
  env: NodeJS.ProcessEnv = process.env,
): ToolDispatch & ToolRunReader & ToolReportReader {
  const key = repoKey(owner, repo);
  const cached = toolRunCache.get(key);
  if (cached) return cached;
  const result = loadGithubAppConfig(env);
  if (!result.ok) {
    throw new GithubAppNotConfiguredError(result.missing);
  }
  const client = new GithubAppToolRun(
    sharedTokenProvider(owner, repo, result.config),
    instrumentedFetch,
  );
  toolRunCache.set(key, client);
  return client;
}

const rerunFailedRunCache = new Map<string, GithubAppRerunFailedRun>();

/** The rerun-failed-run operation's dispatcher for one repository
 * (node P2-N234): its own App token, cached the same way as the
 * preview dispatcher above. */
export function getDefaultRerunFailedRun(
  owner: string,
  repo: string,
  env: NodeJS.ProcessEnv = process.env,
): RerunFailedRun {
  const key = repoKey(owner, repo);
  const cached = rerunFailedRunCache.get(key);
  if (cached) return cached;
  const result = loadGithubAppConfig(env);
  if (!result.ok) {
    throw new GithubAppNotConfiguredError(result.missing);
  }
  const dispatch = new GithubAppRerunFailedRun(
    sharedTokenProvider(owner, repo, result.config),
    instrumentedFetch,
  );
  rerunFailedRunCache.set(key, dispatch);
  return dispatch;
}

const writerCache = new Map<string, GithubAppGitWriter>();

/** The writer the state store commits through, for one repository:
 * the same App and the same per-repository token as the reads. */
export function getDefaultGitWriter(
  owner: string,
  repo: string,
  env: NodeJS.ProcessEnv = process.env,
): GitWriter {
  const key = repoKey(owner, repo);
  const cachedWriter = writerCache.get(key);
  if (cachedWriter) return cachedWriter;
  const result = loadGithubAppConfig(env);
  if (!result.ok) {
    throw new GithubAppNotConfiguredError(result.missing);
  }
  const tokenProvider = sharedTokenProvider(owner, repo, result.config);
  const writer = new GithubAppGitWriter(
    owner,
    repo,
    tokenProvider,
    instrumentedFetch,
  );
  writerCache.set(key, writer);
  return writer;
}

const commitComparerCache = new Map<string, GithubAppCommitComparer>();

/** The compare-commits client the mirror's divergence report reads
 * changed paths through (P2-N192): its own App token, cached the same
 * way as every other per-repository client here. */
export function getDefaultCommitComparer(
  owner: string,
  repo: string,
  env: NodeJS.ProcessEnv = process.env,
): CommitComparer {
  const key = repoKey(owner, repo);
  const cached = commitComparerCache.get(key);
  if (cached) return cached;
  const result = loadGithubAppConfig(env);
  if (!result.ok) {
    throw new GithubAppNotConfiguredError(result.missing);
  }
  const comparer = new GithubAppCommitComparer(
    sharedTokenProvider(owner, repo, result.config),
    instrumentedFetch,
  );
  commitComparerCache.set(key, comparer);
  return comparer;
}

export function getDefaultRegisterFetcher(
  owner: string,
  repo: string,
  env: NodeJS.ProcessEnv = process.env,
): RegisterFetcher {
  return getDefaultGithubFetcher(owner, repo, env);
}

/** The same cached, GitHub-App-backed instance, through the seam the
 * web view reads by (node P2-N021): resolve a ref once, then read each
 * file at that SHA. Throws `GithubAppNotConfiguredError` when called
 * before owner action O3, as `getDefaultRegisterFetcher` does. */
export function getDefaultCommitReader(
  owner: string,
  repo: string,
  env: NodeJS.ProcessEnv = process.env,
): CommitReader {
  return getDefaultGithubFetcher(owner, repo, env);
}

const fetcherCache = new Map<string, GithubAppRegisterFetcher>();

function getDefaultGithubFetcher(
  owner: string,
  repo: string,
  env: NodeJS.ProcessEnv,
): GithubAppRegisterFetcher {
  const key = repoKey(owner, repo);
  const cached = fetcherCache.get(key);
  if (cached) {
    return cached;
  }
  const result = loadGithubAppConfig(env);
  if (!result.ok) {
    throw new GithubAppNotConfiguredError(result.missing);
  }
  const tokenProvider = sharedTokenProvider(owner, repo, result.config);
  const fetcher = new GithubAppRegisterFetcher(
    owner,
    repo,
    tokenProvider,
    instrumentedFetch,
  );
  fetcherCache.set(key, fetcher);
  return fetcher;
}

let showcaseFilesSingleton: GithubAppShowcaseFiles | null = null;

/** The showcase file reader (P5-N056): one instance for every
 * repository, since it takes `owner`/`repo` on each call rather than
 * fixing them at construction (showcaseFiles.ts); each call still
 * resolves and caches that repository's own token through
 * `sharedTokenProvider`. */
export function getDefaultShowcaseFiles(
  env: NodeJS.ProcessEnv = process.env,
): ShowcaseFileReader {
  if (showcaseFilesSingleton) return showcaseFilesSingleton;
  const result = loadGithubAppConfig(env);
  if (!result.ok) {
    throw new GithubAppNotConfiguredError(result.missing);
  }
  showcaseFilesSingleton = new GithubAppShowcaseFiles(
    (owner, repo) => sharedTokenProvider(owner, repo, result.config)(),
    instrumentedFetch,
  );
  return showcaseFilesSingleton;
}

/** Test-only escape hatch: clears every module-level cache so a test
 * can re-exercise configuration loading (e.g. "not configured" after
 * a previous test configured it). Not used, and not needed, by any
 * production code path. */
export function resetDefaultRegisterFetcherForTests(): void {
  fetcherCache.clear();
  commitComparerCache.clear();
  writerCache.clear();
  pullRequestsCache.clear();
  pullRequestDetailsCache.clear();
  previewDispatchCache.clear();
  rerunFailedRunCache.clear();
  checksCache.clear();
  tokenProviders.clear();
  showcaseFilesSingleton = null;
  rateLimitTracker.resetForTests();
}
