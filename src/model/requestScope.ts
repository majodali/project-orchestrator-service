/**
 * The per-request scope the log helper reads (node P2-N262,
 * specification §3): the request identifier and the project a `/mcp`
 * or `/view` call named, and the place (a tool's name or a route's
 * path pattern) it is answering from — set once by the app
 * (src/httpApp.ts) for the whole request, read by `src/model/writeLog.ts`
 * so neither a write-step line nor a service-error line needs its own
 * caller to pass them through every call. A module-level value would
 * be enough under Lambda (one request per container, the plan's own
 * reading), but `AsyncLocalStorage` is permitted there too and costs
 * nothing here — it keeps concurrent requests (local dev, and the
 * test suite's own parallel calls) from ever crossing streams.
 */

import { AsyncLocalStorage } from "node:async_hooks";

import type { ProjectListResolution } from "../projectList.js";

/** The families a GitHub call through `instrumentedFetch`
 * (`src/planRegister/githubRateLimit.ts`'s `wrapFetchWithRateLimit`) is
 * sorted into (node P2-N289, criterion 1): "ref" covers resolving a
 * ref or the default branch to a commit (`commits/{ref}`,
 * `git/ref/heads/{branch}`, the bare repo read) — never the "commit"
 * family below, which is only the call that *creates* a new commit
 * object. */
export const GITHUB_CALL_FAMILIES = [
  "ref",
  "stateRead",
  "journalRead",
  "otherRead",
  "tree",
  "commit",
  "refUpdate",
  "checkRuns",
  "pullRequest",
  "other",
] as const;

export type GithubCallFamily = (typeof GITHUB_CALL_FAMILIES)[number];

export type GithubCallCounts = {
  [family in GithubCallFamily]: number;
} & {
  /** Calls GitHub answered but did not bill against the installation's
   * hourly allowance — a 304 reusing a conditional-GET's cached ETag
   * (P2-N179, criterion 2) — counted apart from the family totals
   * above, which count every call made, billed or not (criterion 1). */
  notBilled: number;
};

export function emptyGithubCallCounts(): GithubCallCounts {
  const counts = { notBilled: 0 } as GithubCallCounts;
  for (const family of GITHUB_CALL_FAMILIES) counts[family] = 0;
  return counts;
}

export interface RequestScope {
  requestId: string | null;
  project: string | null;
  place: string | null;
  /** Every GitHub call made inside this scope, by family (node
   * P2-N289, criterion 1): present only on a scope a real
   * `runWithRequestScope` call built, never on `EMPTY_SCOPE` — so a
   * call made outside any request scope (the CLI, a test, a warm
   * container's module init) counts against nothing and throws
   * nothing (`recordGithubCall` below is a no-op for it). */
  githubCalls?: GithubCallCounts;
  /** Whether this request's own view page was answered from the kept
   * reading rather than a live GitHub call (node P2-N294, criterion
   * 15): set only by `markAnsweredFromReading` below, so the two
   * kinds of request can be told apart on the `github-calls` line
   * alone, without reading the page. */
  answeredFromReading?: boolean;
  /** The deployment's served project list, resolved once per request
   * by the middleware (node P6-N087, specification §3) for a path
   * `needsProjectList` names: `undefined` on a scope no middleware
   * populated (every reader outside one of those paths, and `EMPTY_SCOPE`
   * itself), never mutated once set. */
  projectList?: ProjectListResolution;
}

const EMPTY_SCOPE: RequestScope = {
  requestId: null,
  project: null,
  place: null,
};

const storage = new AsyncLocalStorage<RequestScope>();

/** Runs `fn` with `scope` as the ambient request scope for its whole
 * async extent: every call inside it, however deep, reads this same
 * scope — or a later mutation of it, the object given is shared,
 * never cloned — through `getRequestScope`. Always carries its own
 * fresh `githubCalls` counter (node P2-N289, criterion 1), unless the
 * caller already gave it one of its own. */
export function runWithRequestScope<T>(
  scope: RequestScope,
  fn: () => Promise<T>,
): Promise<T> {
  const withCounts: RequestScope = {
    ...scope,
    githubCalls: scope.githubCalls ?? emptyGithubCallCounts(),
  };
  return storage.run(withCounts, fn);
}

/** The ambient scope, or all-null fields outside any
 * `runWithRequestScope` — every test, the CLI, and anything else that
 * never wraps itself in one, exactly the shape every existing caller
 * already satisfies. */
export function getRequestScope(): RequestScope {
  return storage.getStore() ?? EMPTY_SCOPE;
}

/** Counts one GitHub call against the ambient scope's own `family`
 * total (node P2-N289, criterion 1): a no-op outside any
 * `runWithRequestScope` (`EMPTY_SCOPE` carries no `githubCalls`), so a
 * call made there counts against nothing and throws nothing. */
export function recordGithubCall(
  family: GithubCallFamily,
  billed: boolean,
): void {
  const counts = getRequestScope().githubCalls;
  if (!counts) return;
  counts[family] += 1;
  if (!billed) counts.notBilled += 1;
}

/** Marks the ambient scope's own request as answered from the kept
 * reading (node P2-N294, criterion 15): a no-op outside any
 * `runWithRequestScope`, the same guard `recordGithubCall` above
 * uses, so this never mutates the shared `EMPTY_SCOPE`. */
export function markAnsweredFromReading(): void {
  const scope = getRequestScope();
  if (!scope.githubCalls) return;
  scope.answeredFromReading = true;
}

/** Sets the ambient scope's own resolved project list (node P6-N087):
 * a no-op outside any `runWithRequestScope`, the same guard
 * `recordGithubCall` above uses, so this never mutates the shared
 * `EMPTY_SCOPE`. */
export function setRequestProjectList(list: ProjectListResolution): void {
  const scope = storage.getStore();
  if (!scope) return;
  scope.projectList = list;
}

/** The ambient scope's own resolved project list, or `undefined` on a
 * scope nothing populated (node P6-N087) — every reader outside a
 * path `needsProjectList` names, and the CLI, and every test that
 * never wraps itself in one. */
export function getRequestProjectList(): ProjectListResolution | undefined {
  return getRequestScope().projectList;
}

/** The ambient scope's own `githubCalls` write-step line (node
 * P2-N289, criterion 1): one per request, per checks run and per view
 * request — the caller (`src/httpApp.ts`'s own middleware,
 * `src/checks/consumer.ts`'s `processChecksBatch`) logs it once, after
 * every GitHub call that scope's own work was going to make has
 * already been counted. A no-op outside any `runWithRequestScope`. */
export function logGithubCalls(): void {
  const scope = getRequestScope();
  if (!scope.githubCalls) return;
  console.log(
    JSON.stringify({
      event: "github-calls",
      requestId: scope.requestId,
      project: scope.project,
      place: scope.place,
      answeredFromReading: scope.answeredFromReading === true,
      ...scope.githubCalls,
    }),
  );
}
