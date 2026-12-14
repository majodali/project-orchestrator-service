/**
 * GitHub's own hourly rate limit for the installed App's resource
 * calls (node P2-N179): read from every answer's `x-ratelimit-*`
 * headers and kept as the last-seen snapshot, so the next call — and
 * the health and identity answers — can tell how close the limit is
 * without a GitHub call of their own.
 *
 * At about 20:35 UTC on 2026-12-03 every read and write was refused
 * with "API rate limit exceeded for installation ID 157610856" until
 * the hour's window reset. Nothing in `src/` read these headers
 * before. Once GitHub itself answers the primary rate limit exceeded
 * (HTTP 403, `x-ratelimit-remaining: 0`), the tracker remembers the
 * reset time and refuses every further call through the wrapped fetch
 * below without reaching GitHub again — so a busy hour that does
 * reach the limit stops calling GitHub instead of retrying into it.
 */

import {
  recordGithubCall,
  type GithubCallFamily,
} from "../model/requestScope.js";

const REMAINING_HEADER = "x-ratelimit-remaining";
const LIMIT_HEADER = "x-ratelimit-limit";
const RESET_HEADER = "x-ratelimit-reset";

export interface RateLimitSnapshot {
  readonly limit: number;
  readonly remaining: number;
  /** When this reading resets, GitHub's own `x-ratelimit-reset`
   * (Unix seconds), converted. */
  readonly resetAt: Date;
  /** When this snapshot was taken. */
  readonly seenAt: Date;
}

/** GitHub's hourly limit is reached. `resetAt` is when it clears; no
 * call through the wrapped fetch is retried before then (criterion 4
 * — the tracker itself refuses every call until that time, below). */
export class GithubRateLimitExceededError extends Error {
  readonly resetAt: Date;

  constructor(resetAt: Date) {
    super(
      `GitHub's hourly API limit is reached; it resets at ${resetAt.toISOString()}. ` +
        "Not retried before then.",
    );
    this.name = "GithubRateLimitExceededError";
    this.resetAt = resetAt;
  }
}

/** A header read defensively: a test's bare mock `Response` may carry
 * no `headers` at all, and a real `Response` that answers without the
 * header (an endpoint outside the installation's own limit) is as
 * ordinary as one that has it. */
function safeHeader(res: Response, name: string): string | null {
  try {
    return res.headers?.get?.(name) ?? null;
  } catch {
    return null;
  }
}

function parseIntHeader(value: string | null): number | null {
  if (value === null || !/^\d+$/.test(value)) return null;
  return Number(value);
}

/**
 * The last-seen rate limit, and the one place a 403 that is GitHub's
 * own primary-limit refusal turns into a standing refusal for every
 * later call, until `resetAt`. One instance per deployment (a module
 * singleton below), the same pattern as the installation token cache
 * (githubAppAuth.ts): state a warm Lambda container reuses, nothing
 * this service depends on surviving a cold start.
 */
export class GithubRateLimitTracker {
  private snapshot: RateLimitSnapshot | null = null;
  private exhaustedUntil: Date | null = null;

  /** Reads `x-ratelimit-*` off any GitHub answer, exceeded or not. */
  record(res: Response, now: () => Date = () => new Date()): void {
    const remaining = parseIntHeader(safeHeader(res, REMAINING_HEADER));
    const limit = parseIntHeader(safeHeader(res, LIMIT_HEADER));
    const resetRaw = parseIntHeader(safeHeader(res, RESET_HEADER));
    if (remaining === null || limit === null || resetRaw === null) return;
    this.snapshot = {
      remaining,
      limit,
      resetAt: new Date(resetRaw * 1000),
      seenAt: now(),
    };
    if (remaining <= 0) {
      this.exhaustedUntil = this.snapshot.resetAt;
    }
  }

  /** The most recent reading, or null before any call has answered
   * with the headers (criterion 5: read without a GitHub call). */
  lastSeen(): RateLimitSnapshot | null {
    return this.snapshot;
  }

  /** `remaining / limit` of the last-seen reading, or null before one
   * exists — a caller with no reading yet never treats that as low. */
  remainingShare(): number | null {
    if (this.snapshot === null || this.snapshot.limit === 0) return null;
    return this.snapshot.remaining / this.snapshot.limit;
  }

  /** Whether the last-seen remaining share is below `share` (criterion
   * 3). False while there is no reading yet. */
  isLow(share: number): boolean {
    const remainingShare = this.remainingShare();
    return remainingShare !== null && remainingShare < share;
  }

  /** Throws `GithubRateLimitExceededError` when a previous call already
   * saw the limit exceeded and `now` is still before the reset
   * (criterion 4): called before every network attempt, so the service
   * stops calling GitHub rather than retrying into the same refusal. */
  refuseIfExhausted(now: Date): void {
    if (this.exhaustedUntil !== null && now < this.exhaustedUntil) {
      throw new GithubRateLimitExceededError(this.exhaustedUntil);
    }
    if (this.exhaustedUntil !== null && now >= this.exhaustedUntil) {
      this.exhaustedUntil = null;
    }
  }

  /** Test-only: back to no reading at all. */
  resetForTests(): void {
    this.snapshot = null;
    this.exhaustedUntil = null;
  }
}

/** The state file's own path (`src/model/store.ts`'s `STATE_PATH`):
 * named here, not imported, to keep this module free of `src/model/`
 * (which already imports from `src/planRegister/`) — the two literals
 * move together only because both are effectively frozen (a change to
 * either is a plan change the rulings require naming, RU-012's own
 * discipline for a shared literal with no package to hold it once). */
const STATE_PATH_LITERAL = "orchestration/state.json";

/** A calendar-month journal file, or the frozen pre-rotation journal
 * (`src/model/store.ts`'s `JOURNAL_DIR`/`FROZEN_JOURNAL_PATH`): same
 * reason as `STATE_PATH_LITERAL` above for not importing it. */
const JOURNAL_PATH_PATTERN =
  /^orchestration\/journal(\.jsonl|\/\d{4}-\d{2}\.jsonl)$/;

/** Sorts one GitHub call into its family (node P2-N289, criterion 1),
 * read from the URL and the method alone — the one classification
 * every `instrumentedFetch` call passes through, so a family newly
 * read here never drifts from the request scope's own log line. */
export function classifyGithubCall(
  url: string,
  method: string,
): GithubCallFamily {
  let pathname: string;
  try {
    pathname = new URL(url).pathname;
  } catch {
    return "other";
  }
  const m = method.toUpperCase();
  if (/\/contents\//.test(pathname)) {
    const path = decodeURIComponent(pathname.split("/contents/")[1] ?? "");
    if (path === STATE_PATH_LITERAL) return "stateRead";
    if (JOURNAL_PATH_PATTERN.test(path)) return "journalRead";
    return "otherRead";
  }
  if (/\/git\/trees$/.test(pathname) && m === "POST") return "tree";
  if (/\/git\/commits$/.test(pathname) && m === "POST") return "commit";
  if (/\/git\/refs?\/heads\//.test(pathname) && m === "PATCH") {
    return "refUpdate";
  }
  if (/\/git\/refs?\/heads\//.test(pathname) && m === "GET") return "ref";
  if (/\/commits\/[^/]+$/.test(pathname) && m === "GET") return "ref";
  if (/^\/repos\/[^/]+\/[^/]+$/.test(pathname) && m === "GET") return "ref";
  if (/\/check-runs/.test(pathname)) return "checkRuns";
  if (/\/(pulls|issues|rules\/branches|rulesets)(\/|$)/.test(pathname)) {
    return "pullRequest";
  }
  return "other";
}

/**
 * Wraps `fetchImpl` so every call: refuses outright (no network call)
 * while a previous answer's exceeded limit has not yet reset
 * (criterion 4); otherwise calls through, records the answer's
 * `x-ratelimit-*` headers (criterion 3) and, by family, the ambient
 * request scope's own call count (node P2-N289, criterion 1 — never
 * the App-JWT calls, which reach the network through their own bare
 * `fetch` and never pass through here, specification §3); and, when
 * GitHub itself answers the primary limit exceeded (HTTP 403,
 * `remaining: 0`), throws the same clear error instead of handing the
 * 403 up as an ordinary `GithubFetchError`/`GitWriteError`/etc.
 */
export function wrapFetchWithRateLimit(
  fetchImpl: typeof fetch,
  tracker: GithubRateLimitTracker,
  now: () => Date = () => new Date(),
): typeof fetch {
  return async function rateLimitedFetch(
    ...args: Parameters<typeof fetch>
  ): Promise<Response> {
    tracker.refuseIfExhausted(now());
    const [input, init] = args;
    const family = classifyGithubCall(String(input), init?.method ?? "GET");
    let res: Response;
    try {
      res = await fetchImpl(...args);
    } catch (err) {
      // A call that never answered — a network error, an abort — is a
      // call all the same: counted here (billed, for lack of a 304 to
      // say otherwise), so the family total never misses it (criterion
      // 1's "every call through instrumentedFetch is counted").
      recordGithubCall(family, true);
      throw err;
    }
    tracker.record(res, now);
    recordGithubCall(family, res.status !== 304);
    const remaining = parseIntHeader(safeHeader(res, REMAINING_HEADER));
    if (res.status === 403 && remaining === 0) {
      const resetRaw = parseIntHeader(safeHeader(res, RESET_HEADER));
      const resetAt =
        resetRaw !== null ? new Date(resetRaw * 1000) : new Date(now());
      throw new GithubRateLimitExceededError(resetAt);
    }
    return res;
  } as typeof fetch;
}
