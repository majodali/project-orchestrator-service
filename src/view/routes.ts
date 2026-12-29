/**
 * The web view's routes on the existing Hono app (node P2-N021, task
 * E1; the specification of P2-N003, "Routes on the existing function",
 * decision 3; moved under a project path by P2-N057):
 *
 *   GET  /view/sign-in  the sign-in form
 *   POST /view/sign-in  the exchange of the view token for the view cookie
 *   GET  /view          the index: one row per project this deployment
 *        serves, each with its offered, in-flight and
 *        waiting-on-the-owner counts and a link to its tree (P2-N057,
 *        criterion 1; ./indexPage.ts)
 *   GET  /view/<owner>/<repo>  the tree page over that project's state
 *        file
 *   GET  /view/<owner>/<repo>/node/<node ID>  a node page
 *   GET  /view/<owner>/<repo>/task/<task ID>  a task page
 *   GET  /view/<owner>/<repo>/api/node/<node ID>  the node panel beside
 *        the tree (node P5-N017), fetched and shown in place of the
 *        node page when the tree's script runs
 *   GET  /view/<owner>/<repo>/api/changed-since/<SHA>  the node
 *        identifiers that changed between that commit and the current
 *        one (node P5-N019, X2), for the script to mark against the
 *        SHA it kept in `localStorage` (D224) of the commit the owner
 *        last had open
 *   GET  /view/<owner>/<repo>/api/tree  the skeleton (node P5-N020,
 *        X3 of the specification of P5-N003): the tree without its
 *        prose, for the script to patch the rendered rows against on
 *        a background update instead of fetching the whole page
 *   POST /view/<owner>/<repo>/decision/<decision ID>/close  the
 *        owner's answer to an open decision, committed through that
 *        project's store alone (milestone 4; P2-N057, criterion 5)
 *   POST /view/<owner>/<repo>/decision/<decision ID>/discuss  "Discuss
 *        with the assistant" (node P5-N051): posts one wake comment
 *        naming the decision to the mailbox a session has registered,
 *        and records the call in the journal alone — never a write of
 *        orchestration/state.json, and never closes, changes or gates
 *        the decision
 *   POST /view/<owner>/<repo>/node/<node ID>/action  one lifecycle
 *        action on a node (approve its start, lift its hold, accept
 *        its review), committed through that project's store alone
 *   POST /view/<owner>/<repo>/node/<node ID>/operation  one operation
 *        from the fixed allowlist (node P2-N234; ./operations.js):
 *        `rerun-failed-run`, GitHub's rerun-failed-jobs through the
 *        App, is its only member in this slice. Records the call in
 *        the journal alone, exactly as "Discuss with the assistant"
 *        above does — never a write of orchestration/state.json.
 *   GET  /view/<owner>/<repo>/version  that project's default branch's
 *        SHA, for a live page's script to poll (P2-N057; the interval,
 *        P5-N002, criterion 1); answered from a short per-project
 *        memory (VERSION_CACHE_MS, below) — node P2-N025, C5 removed
 *        the independent, slower `?poll=safety` request this route
 *        once also answered, so this is now the one GitHub read an
 *        open page can still cause, only once the marker's own
 *        presigned URL has expired or none is configured, capped at
 *        1,800 an hour by that memory — the safety poll's own GitHub
 *        reads are gone with it, with no figure to add back (criterion
 *        18c). Also carries `unexpected` from the configured marker,
 *        when there is one (criterion 18d), read fresh on every call
 *        — before that memory is checked, so a cache hit on the SHA
 *        is still an S3 read — up to POLL_MS's own rate, 1,200 an hour
 *        per open tab
 *   GET  /view/app.js  the view's one first-party script
 *        (src/view/appScript.ts), served with a script content type
 *   GET  /view/go  the project select's own target (node P5-N048,
 *        criterion 1): `?to=<owner>/<repo>` redirects to that
 *        project's tree, reading and writing nothing
 *
 * The old, single-project paths — bare `/view/node/<id>` and
 * `/view/task/<id>` — redirect to the first project's (P2-N057,
 * criterion 3), so a bookmark keeps working; the bare `/view/version`
 * they once polled keeps answering the first project's SHA the same
 * way, for a page cached from before this deployment moved. The old
 * write paths, `/view/decision/<id>/close` and
 * `/view/node/<id>/action`, carry no such redirect: `acceptsPost`
 * below no longer matches them, so a `POST` there is refused by the
 * method guard before any route is tried.
 *
 * `/view/<owner>/<repo>` and the paths under it are refused, nothing
 * read, for an `owner`/`repo` outside the deployment's project list
 * (`resolveProject`, below) — the same list `/mcp/<owner>/<repo>`
 * resolves against (src/httpApp.ts) — so an App token good for one
 * repository in the account cannot be walked to another through the
 * view (the plan's own risk, "One App token for several
 * repositories").
 *
 * Since the rebuild's milestone 2 every page reads `orchestration/
 * state.json` at the page's commit (./stateRead.ts); the tree and node
 * pages also read the current and previous month's journal file at
 * the same commit,
 * for the open `merge-watch-failed` reports they show beside the
 * commit-check line (P2-N080, C2; ./mergeWatchFailures.ts).
 * A write goes through the same store as the MCP tools
 * (src/model/store.ts): checked, rendered, one commit on the default
 * branch, one journal event; nothing is held outside git. After a
 * write the browser is sent back to the page, which names the commit.
 * The two write routes also run the fire check (P2-N048, design 1)
 * exactly as a session's tool call does, since the owner's own clicks
 * here are writes too — against the one project the write's own path
 * names, never another (P2-N057, criterion 5).
 *
 * Every other `/view` route requires a valid view cookie and refuses a
 * request without one by a `303` to the sign-in page, except a
 * background call under the `/api/` path scheme (node P5-N017; D225),
 * which is refused with a bare `401` instead: the script fetching it
 * cannot act on a redirect to an HTML page. Only the sign-in and the
 * two write routes accept `POST`; nothing accepts any other
 * method (V17). A `POST` the browser marks as cross-site
 * (`Sec-Fetch-Site`), or whose `Origin` names another host, is refused
 * (403); the pages' `Referrer-Policy: no-referrer` makes browsers send
 * `Origin: null` on their own form posts, so a null origin decides
 * nothing. The cookie's `SameSite=Strict` is the defence beneath both:
 * a cross-site request carries no cookie and is sent to sign in. One
 * cookie, issued and checked exactly as before P2-N057, covers every
 * project: it is sent with `Path=/view` (./viewAuth.ts) and
 * `isViewPath` matches every path under `/view/`, project paths
 * included. Every `/view` response carries the security headers of
 * `VIEW_SECURITY_HEADERS` (V11).
 *
 * The view reads the repository through `CommitReader` and writes
 * through `GitWriter`, and nothing else (V6).
 */

import type { Context, Hono, MiddlewareHandler } from "hono";
import { getCookie } from "hono/cookie";

import { VIEW_APP_SCRIPT } from "./appScript.js";
import {
  changedNodesSince,
  checkChildOf,
  childrenOf,
  nodesById,
  openTaskByNode,
} from "../model/check.js";
import {
  NODE_ACTIONS,
  closeDecision,
  nodeActionInput,
  updateNode,
  type NodeAction,
} from "../model/mutations.js";
import {
  NotFoundError,
  StateStore,
  StateUnreadableError,
  WriteAttemptsExhaustedError,
  WriteRefusedError,
  journalPathFor,
  previousMonth,
  type WriteResult,
} from "../model/store.js";
import type { Node, State } from "../model/schema.js";
import { remainingTimeMs } from "../lambdaRemainingTime.js";
import { GithubAppAuthError } from "../planRegister/githubAppAuth.js";
import {
  GithubAppNotConfiguredError,
  describeLastSeenGithubRateLimit,
  getDefaultCommitChecks,
  getDefaultCommitReader,
  getDefaultGitWriter,
  getDefaultPullRequestDetails,
  getDefaultPullRequests,
  getDefaultRerunFailedRun,
  getDefaultShowcaseFiles,
  getDefaultToolRun,
  isGithubAllowanceLow,
  VIEW_LOW_ALLOWANCE_SHARE,
} from "../planRegister/defaultFetcher.js";
import {
  getRequestProjectList,
  markAnsweredFromReading,
} from "../model/requestScope.js";
import { PROJECTS_PATH } from "../projectList.js";
import { resolveFence } from "../model/fences.js";
import { dispatchAfterMergeTools } from "../toolRun/afterMergeDispatch.js";
import type { RerunFailedRun } from "../planRegister/rerunFailedRun.js";
import { isOperation, operationStartedLine } from "./operations.js";
import {
  flushPendingCheckSkips,
  recordSkippedCheck,
} from "../fire/checkSkip.js";
import { findProject, parseProjectId, projectId } from "../projects.js";
import type { Project } from "../projects.js";
import {
  defaultMarkerOrigin,
  getDefaultVersionMarker,
} from "../marker/default.js";
import type { VersionMarker, VersionMarkerData } from "../marker/default.js";
import { GitConflictError, GitWriteError } from "../planRegister/gitWriter.js";
import type { GitWriter } from "../planRegister/gitWriter.js";
import type { HeldStateWriter } from "../heldState/heldStateStore.js";
import {
  readHeldStateMode,
  type HeldStateMode,
} from "../heldState/settings.js";
import type { CommitReader } from "../planRegister/registerFetcher.js";
import {
  FileTooLargeError,
  GithubFetchError,
} from "../planRegister/registerFetcher.js";
import { GithubRateLimitExceededError } from "../planRegister/githubRateLimit.js";
import type { CommitChecks } from "../planRegister/commitChecks.js";
import {
  NotMergeableError,
  PullRequestError,
  appendMergeRefusalLine,
  ensureMerged,
  mergeableStateReason,
  mergeRefusalRawText,
  parsePullRequestRef,
  type PullRequests,
} from "../planRegister/pullRequests.js";
import {
  ShowcaseFileNotFoundError,
  ShowcaseFileTooLargeError,
  SHOWCASE_MAX_BYTES,
  type ShowcaseFileReader,
} from "../planRegister/showcaseFiles.js";
import {
  IMPROVEMENT_TEXT_MAX_CHARS,
  levelProblem,
  showcasePathProblem,
  STEPS,
  type ImprovementPlace,
  type ShowcaseEntry,
  type Step,
} from "../model/schema.js";
import type {
  PullRequestDetails,
  PullRequestDetailsAnswer,
} from "../planRegister/pullRequestDetails.js";
import {
  addImprovementEntry,
  effectiveMergeRule,
  effectiveTools,
  expectedHeads,
  mergeSetOf,
  offerOn,
  parseMergeRuleSetting,
  parseToolsSettings,
  pullRequestsOf,
  repositoryOf,
  supersededPullRequestsOf,
  type MergeRule,
} from "../model/loop.js";
import { appendMergeRuleFinishedLine } from "../mergeRuleJournal.js";
import { requirePendingDocs } from "../pendingDocs.js";
import { defaultFireRuntime } from "../fire/default.js";
import {
  parseRunJournal,
  prRevertedLine,
  runAttentionLine,
  viewFocusLine,
} from "../model/runLedger.js";
import { parseJournal, parseTaskOpens } from "../fire/ledger.js";
import { RUN_JOURNAL_MONTHS } from "../fire/budgetRun.js";
import {
  parseCloseRefusedLines,
  parseStepOfferedLines,
} from "../model/measuresLedger.js";
import { parseMergeRefusedLines } from "../planRegister/pullRequests.js";
import { buildAllFlowFigures } from "../model/flows.js";
import { buildProjectMeasuresOverWindows } from "../model/projectMeasures.js";
import { parseMeasureSettings } from "../measure/settings.js";
import { parseImproveSettings } from "../improve/settings.js";
import { readSettingsText, SETTINGS_PATH } from "../settingsFile.js";
import {
  DISABLED_TASK_LIVENESS_SETTINGS,
  parseTaskLivenessSettings,
  type TaskLivenessSettings,
} from "../model/taskLiveness.js";
import {
  appendMergeWatchLines,
  runAfterMergeToolCheck,
  runFireAgain,
  runFireCheck,
  runMergeWatchCheck,
  type FireCheckPreRead,
  type FireRuntime,
} from "../fire/run.js";
import { renderIndexPage, type ProjectRow } from "./indexPage.js";
import { OTHER_ANSWER } from "./actions.js";
import {
  PageReadError,
  ShaPathCache,
  readOptionalAtPageSha,
  readPageFiles,
} from "./commitRead.js";
import type { PageFiles } from "./commitRead.js";
import type { ErrorPageCommit, PageCommit } from "./html.js";
import {
  failedWatchesForNode,
  openFailedWatches,
  type FailedWatch,
} from "./mergeWatchFailures.js";
import { openWaitsFromJournal } from "./deploymentWaits.js";
import {
  latestRegisteredMailbox,
  liveWatchesForNode,
  parseWatchJournal,
  type LiveWatch,
} from "../watch/ledger.js";
import { discussDecision } from "../wake/decisionDiscuss.js";
import { getDefaultMailboxComments } from "../wake/default.js";
import type { MailboxComments } from "../wake/mailboxComment.js";
import {
  PROJECT_GO_PATH,
  VIEW_APP_SCRIPT_PATH,
  escapeHtml,
  pageHeader,
  pageShell,
  projectSelect,
  sourceLine,
  viewLink,
  viewSecurityHeaders,
} from "./html.js";
import {
  improvementsPagePath,
  renderImprovementsPage,
} from "./improvementsPage.js";
import { errorsPagePath, renderErrorsPage } from "./errorsPage.js";
import {
  countWithinWindow,
  parseServiceErrorLines,
} from "../model/serviceErrorLedger.js";
import { readKilledRequests } from "../model/killedRequests.js";
import type { LogEventsClient } from "../model/killedRequests.js";
import { flowsPagePath, renderFlowsPage } from "./flowsPage.js";
import { measuresPagePath, renderMeasuresPage } from "./measuresPage.js";
import { renderNodeMain, renderNodePage } from "./nodePage.js";
import {
  renderNodePanel,
  renderNodePanelError,
  renderNodePanelNotFound,
} from "./nodePanel.js";
import {
  focusPostPath,
  nodePagePath,
  projectPath,
  taskPagePath,
  VIEW_SESSION,
  type PullRequestPanelInfo,
} from "./parts.js";
import { STATE_PATH, stateAtPage } from "./stateRead.js";
import { renderTaskPage } from "./taskPage.js";
import { openMode, renderTreePage } from "./treePage.js";
import { buildSkeleton } from "./treeSkeleton.js";
import {
  VIEW_COOKIE_NAME,
  loadViewTokenConfig,
  signShowcaseToken,
  verifyShowcaseToken,
  verifyViewCookie,
  viewCookieHeader,
  viewTokenMatches,
} from "./viewAuth.js";
import { recordServiceError } from "../model/writeLog.js";

/** A test's override for one project (P2-N057): a project this does
 * not name falls back to `ViewOptions`' own singular fields (below),
 * unchanged from before this node — so every single-project test
 * keeps working with no change to its own setup. */
export interface ProjectOverride {
  owner: string;
  repo: string;
  reader?: CommitReader;
  /** Test-only: the git writer (P2-N219). Production uses the GitHub
   * App, the same per-repository writer every tool write commits
   * through (src/stateTools.ts). */
  writer?: GitWriter;
  store?: StateStore;
  pullRequests?: PullRequests;
  pullRequestDetails?: PullRequestDetails;
  checks?: CommitChecks;
  fire?: FireRuntime;
  /** Test-only: the mailbox comment client (P5-N051, "Discuss with
   * the assistant"). Production uses the App. */
  mailboxComments?: MailboxComments;
  /** Test-only: the `rerun-failed-run` operation's dispatcher (node
   * P2-N234). Production uses the App. */
  rerunFailedRun?: RerunFailedRun;
  /** Test-only: the version marker (node P2-N025, C3). Production
   * builds one over the configured bucket, or serves no marker URL
   * and writes none when `STATE_BUCKET_NAME` is unset
   * (src/marker/default.ts). */
  marker?: VersionMarker;
  /** Test-only: the held state's writer (node P2-N025, C4; P2-N219).
   * Production's own instance is never built here — `ViewOptions.held`'s
   * own doc comment explains why. */
  held?: HeldStateWriter;
  showcaseFiles?: ShowcaseFileReader;
}

export interface ViewOptions {
  /** Test-only: the repository reader. Production uses the GitHub App.
   * Serves every project a `projects` entry does not name. */
  reader?: CommitReader;
  /** Test-only: the git writer, for every project a `projects` entry
   * does not name. Production uses the GitHub App (P2-N219). */
  writer?: GitWriter;
  /** Test-only: the store the forms write through. Production builds
   * one over the GitHub App. Serves every project a `projects` entry
   * does not name. */
  store?: StateStore;
  /** Test-only: the pull request client. Production uses the App. */
  pullRequests?: PullRequests;
  /** Test-only: the pull request detail reader (P5-N036), the same
   * reader a verify claim's answer reads (P2-N087). Production uses
   * the App. */
  pullRequestDetails?: PullRequestDetails;
  /** Test-only: the commit check reader. Production uses the App. */
  checks?: CommitChecks;
  /** Test-only: the clock. */
  now?: () => Date;
  /** Test-only: the fire check's runtime (P2-N048, design 1: the
   * view's own writes — a decision answered, a start approved, a hold
   * lifted, a review accepted — commit too, and run the fire check
   * exactly as a session's tool call does). Production builds one
   * from the written-to project. A test that gives neither this nor a
   * working project skips it, firing nothing. */
  fire?: FireRuntime;
  /** Test-only: the mailbox comment client (P5-N051), for a project
   * no `projects` entry overrides. Production uses the App, keyed by
   * the mailbox's own repository (never necessarily this view's own
   * project). */
  mailboxComments?: (owner: string, repo: string) => MailboxComments;
  /** Test-only: the `rerun-failed-run` operation's dispatcher (node
   * P2-N234), for a project no `projects` entry overrides. Production
   * uses the App, keyed by the node's own project. */
  rerunFailedRun?: (owner: string, repo: string) => RerunFailedRun;
  /** Test-only: per-project overrides, for a test over more than one
   * project (P2-N057). */
  projects?: ProjectOverride[];
  /** Test-only: the version marker (node P2-N025, C3). Serves every
   * project a `projects` entry does not name, the same way `store`
   * above does. Production builds one over the configured bucket. */
  marker?: VersionMarker;
  /** The held state's writer (node P2-N025, C4; P2-N219): `undefined`
   * on a deployment with no held state configured, or under
   * `HELD_STATE=off`, exactly as `StateStore`'s own `held` option
   * reads it (src/model/store.ts). Unlike every other field above,
   * the view builds no production default of its own for this one:
   * `getDefaultHeldStateWriter` (src/heldState/default.ts) reaches
   * DynamoDB and SQS, which the view's module graph must not
   * (test/viewSource.test.ts, V6/V17), so `src/httpApp.ts` builds it
   * and passes it here instead. Serves every project a `projects`
   * entry does not name, the same way `store` and `marker` do; a test
   * may pass its own fake directly. */
  held?: HeldStateWriter;
  /** `HELD_STATE`'s own reading (node P2-N025, C4; this node,
   * P2-N195): a test override — production reads
   * `readHeldStateMode()` (src/heldState/settings.ts) itself, since,
   * unlike `held` above, it touches no AWS client and the view's
   * module graph may read it directly (V6/V17). */
  heldStateMode?: HeldStateMode;
  /** Test-only: the showcase file reader (P5-N056). Production uses
   * the App. Not per-project: it takes `owner`/`repo` on each call. */
  showcaseFiles?: ShowcaseFileReader;
  /** Test-only: the store's own remaining-time budget (P2-N176,
   * criterion 1/3). Production reads the Lambda context off each
   * request instead (`remainingTimeMs`, src/lambdaRemainingTime.ts);
   * absent outside Lambda, same as the state tools' own. Also bounds
   * the killed-request read below (P2-N267), the same signal. */
  getRemainingTimeMs?: () => number;
  /** The killed-request read's own log client (node P2-N267,
   * specification §6): `undefined` outside Lambda is handled inside
   * `readKilledRequests` itself (no log group to read), so this field
   * exists only for a test's fake. Production builds
   * `getDefaultLogEventsClient()` (src/model/killedRequestsDefault.ts)
   * in `src/httpApp.ts`, never here: that module reaches
   * `@aws-sdk/client-cloudwatch-logs`, which the view's module graph
   * must not (test/viewSource.test.ts, V6/V17). Not per-project: it
   * always reads this one deployment's own function and log group. */
  killedRequestsClient?: LogEventsClient;
}

const SIGN_IN_PATH = "/view/sign-in";
const DECISION_CLOSE = /^\/view\/[^/]+\/[^/]+\/decision\/[^/]+\/close$/;
const DECISION_DISCUSS = /^\/view\/[^/]+\/[^/]+\/decision\/[^/]+\/discuss$/;
const NODE_ACTION = /^\/view\/[^/]+\/[^/]+\/node\/[^/]+\/action$/;
const NODE_OPERATION = /^\/view\/[^/]+\/[^/]+\/node\/[^/]+\/operation$/;
const NODE_NOTICE = /^\/view\/[^/]+\/[^/]+\/node\/[^/]+\/notice$/;
const DECISION_NOTICE = /^\/view\/[^/]+\/[^/]+\/decision\/[^/]+\/notice$/;
const TASK_NOTICE = /^\/view\/[^/]+\/[^/]+\/task\/[^/]+\/notice$/;
const PROJECT_NOTICE = /^\/view\/[^/]+\/[^/]+\/notice$/;
const IMPROVEMENTS_NOTICE = /^\/view\/[^/]+\/[^/]+\/improvements\/notice$/;
/** The live page's background focus post (P6-N011, "The time the
 * view was in focus"): `navigator.sendBeacon`, never the action
 * forms' script. */
const FOCUS_POST = /^\/view\/[^/]+\/[^/]+\/focus$/;
const NODE_ATTENTION = /^\/view\/[^/]+\/[^/]+\/node\/[^/]+\/attention$/;
const NODE_VALUE = /^\/view\/[^/]+\/[^/]+\/node\/[^/]+\/value$/;
const NODE_REVERTED = /^\/view\/[^/]+\/[^/]+\/node\/[^/]+\/reverted$/;
const NODE_FIRE_AGAIN = /^\/view\/[^/]+\/[^/]+\/node\/[^/]+\/fire-again$/;
const SHA = /^[0-9a-f]{40}$/;
/** A showcase content path (P5-N056, criterion 3): authenticated by
 * its own signed token, never the view cookie, so a sandboxed entry's
 * own requests — which a sandboxed document's opaque origin keeps the
 * cookie off (viewAuth.ts's `signShowcaseToken` doc comment) — still
 * reach it; excluded from `cookieGuard` and from `securityHeaders`'s
 * fixed policy, which the route sets its own narrower one instead of. */
const SHOWCASE_FILE = /^\/view\/[^/]+\/[^/]+\/showcase\//;

/** The paths that accept `POST`. */
function acceptsPost(path: string): boolean {
  return (
    path === SIGN_IN_PATH ||
    DECISION_CLOSE.test(path) ||
    DECISION_DISCUSS.test(path) ||
    NODE_ACTION.test(path) ||
    NODE_OPERATION.test(path) ||
    NODE_NOTICE.test(path) ||
    DECISION_NOTICE.test(path) ||
    TASK_NOTICE.test(path) ||
    IMPROVEMENTS_NOTICE.test(path) ||
    PROJECT_NOTICE.test(path) ||
    FOCUS_POST.test(path) ||
    NODE_ATTENTION.test(path) ||
    NODE_VALUE.test(path) ||
    NODE_REVERTED.test(path) ||
    NODE_FIRE_AGAIN.test(path)
  );
}

export function isViewPath(path: string): boolean {
  return path === "/view" || path.startsWith("/view/");
}

/** A background call under the path scheme (`/view/<owner>/<repo>/api/…`,
 * D225): an expired cookie answers it `401` with no body, never the
 * `303` a document request gets, because the script fetching it
 * cannot act on a redirect to an HTML sign-in page. */
const API_PATH = /^\/view\/[^/]+\/[^/]+\/api\//;
function isApiPath(path: string): boolean {
  return API_PATH.test(path) || FOCUS_POST.test(path);
}

function nowSeconds(now: () => Date): number {
  return Math.floor(now().getTime() / 1000);
}

function htmlResponse(
  c: Context,
  html: string,
  status: 200 | 400 | 401 | 403 | 404 | 405 | 409 | 422 | 429 | 500 | 502,
): Response {
  return c.html(html, status);
}

function simplePage(
  c: Context,
  title: string,
  message: string,
  status: 400 | 401 | 403 | 404 | 405 | 409 | 422 | 500 | 502,
  back?: string,
): Response {
  const body = [
    sourceLine(undefined, undefined),
    "<main>",
    `<h1>${escapeHtml(title)}</h1>`,
    `<p class="error pre" data-error>${escapeHtml(message)}</p>`,
    back ? `<p><a href="${escapeHtml(back)}">Back</a></p>` : "",
    "</main>",
  ].join("\n");
  return htmlResponse(c, pageShell(title, body), status);
}

/** An operation's answer (node P5-N087): JSON for the view's own
 * script, which marks its own fetch with `Accept: application/json`
 * (./appScript.ts); a plain form submission's `Accept` never contains
 * that, so the one case this tells apart from the script's is the
 * one the script cannot have taken over — not yet attached its
 * delegated submit listener, or running with no script at all (D223)
 * — where a bare JSON document would otherwise become the whole page
 * (the incident this node answers). That plain submission instead
 * gets a page it can read, named by the operation's own message, with
 * a way back to the node's own page. */
function operationAnswer(
  c: Context,
  started: boolean,
  message: string,
  status: 200 | 400,
  back: string,
): Response {
  const wantsJson = (c.req.header("Accept") ?? "").includes("application/json");
  if (!wantsJson) {
    const title = started ? "Operation started" : "Operation not started";
    const body = [
      sourceLine(undefined, undefined),
      "<main>",
      `<h1>${escapeHtml(title)}</h1>`,
      `<p class="${started ? "note" : "error"}" data-operation-result>${escapeHtml(message)}</p>`,
      `<p><a href="${escapeHtml(back)}">Back</a></p>`,
      "</main>",
    ].join("\n");
    return htmlResponse(c, pageShell(title, body), status);
  }
  return c.json({ operation: { started, message } }, status);
}

function signInPage(message: string | undefined): string {
  const body = [
    sourceLine(undefined, undefined),
    '<main class="narrow">',
    "<h1>Sign in to the plan view</h1>",
    message ? `<p class="error">${escapeHtml(message)}</p>` : "",
    `<form method="post" action="${SIGN_IN_PATH}">`,
    '<p><label for="token">View token</label></p>',
    '<p><input id="token" name="token" type="password" autocomplete="current-password" required></p>',
    '<p><button type="submit">Sign in</button></p>',
    "</form>",
    "</main>",
  ].join("\n");
  return pageShell("Sign in", body);
}

/** GitHub's status for a failed read, where the error carries one. */
function githubStatus(err: unknown): number | undefined {
  if (err instanceof GithubFetchError || err instanceof GithubAppAuthError) {
    return err.status;
  }
  return undefined;
}

/**
 * The error page (V3): it names the ref, the failing file and GitHub's
 * status, carries the header (V2) and the limit line (V13), and shows
 * no plan content.
 */
function errorPage(
  c: Context,
  err: unknown,
  requestedRef: string | undefined,
  repo: { owner: string; repo: string },
  now: () => Date,
  selfPath = "/view",
  projects?: readonly Project[],
): Response {
  const failure = err instanceof PageReadError ? err : undefined;
  const underlying = failure ? failure.underlying : err;
  const status = githubStatus(underlying);
  const commit: ErrorPageCommit = {
    owner: repo.owner,
    repo: repo.repo,
    requestedRef,
    resolvedRef: failure?.resolvedRef,
    sha: failure?.sha,
    fetchedAt: now().toISOString(),
    githubRateLimit: describeLastSeenGithubRateLimit(),
  };
  const tooLarge =
    underlying instanceof FileTooLargeError ? underlying : undefined;
  const what =
    failure?.path === undefined
      ? `The ref ${requestedRef === undefined ? "(none requested: the default branch)" : JSON.stringify(requestedRef)} did not resolve to a commit.`
      : tooLarge !== undefined
        ? `The file ${failure.path} is ${tooLarge.size} bytes at ${failure.sha}, and this page refuses it: ${tooLarge.reason}.`
        : `The file ${failure.path} could not be read at ${failure.sha}.`;
  const statusLine =
    status === undefined
      ? `<p>GitHub status: <span data-github-status>none</span> (${escapeHtml(underlying instanceof Error ? underlying.message : String(underlying))})</p>`
      : `<p>GitHub status: <span data-github-status>${status}</span></p>`;
  const body = [
    pageHeader(commit, selfPath),
    projects ? projectSelect(projects, commit) : "",
    sourceLine(commit, commit.sha),
    "<main>",
    "<h1>The page could not be read</h1>",
    `<p class="error">${escapeHtml(what)}</p>`,
    failure?.path === undefined
      ? ""
      : `<p>Failing file: <code data-failing-file>${escapeHtml(failure.path)}</code></p>`,
    tooLarge === undefined
      ? ""
      : `<p>File size: <span data-file-size>${tooLarge.size}</span> bytes</p>`,
    statusLine,
    "</main>",
  ].join("\n");
  const pageStatus =
    underlying instanceof GithubAppNotConfiguredError
      ? 500
      : underlying instanceof GithubRateLimitExceededError
        ? 429
        : status === 404 || status === 422
          ? 404
          : 502;
  return htmlResponse(c, pageShell("Read failed", body), pageStatus);
}

/** The commit a page read, for its header. */
function pageCommit(
  source: CommitReader,
  requestedRef: string | undefined,
  page: PageFiles,
): PageCommit {
  return {
    owner: source.owner,
    repo: source.repo,
    requestedRef,
    resolvedRef: page.resolvedRef,
    sha: page.sha,
    fetchedAt: page.fetchedAt,
    githubRateLimit: describeLastSeenGithubRateLimit(),
  };
}

/**
 * A `404` for an ID the files at the page's commit do not name (V9).
 * It carries the header (V2) and the limit line (V13), and names the
 * ID and the SHA.
 */
function notFoundPage(
  c: Context,
  commit: PageCommit,
  selfPath: string,
  what: string,
  projects: readonly Project[],
): Response {
  const body = [
    pageHeader(commit, selfPath),
    projectSelect(projects, commit),
    sourceLine(commit, commit.sha),
    "<main>",
    `<p><a href="${escapeHtml(viewLink(projectPath(commit.owner, commit.repo), commit.requestedRef))}">Plan tree</a></p>`,
    "<h1>Not found at this commit</h1>",
    `<p class="error" data-not-found>${escapeHtml(what)}</p>`,
    "</main>",
  ].join("\n");
  return htmlResponse(c, pageShell("Not found", body), 404);
}

/** The content type a showcase entry's extension gives (P5-N056,
 * criterion 2); an extension not named here is served generically,
 * never guessed from its bytes. */
const SHOWCASE_CONTENT_TYPES: Readonly<Record<string, string>> = {
  html: "text/html; charset=utf-8",
  htm: "text/html; charset=utf-8",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  pdf: "application/pdf",
  txt: "text/plain; charset=utf-8",
  md: "text/markdown; charset=utf-8",
  json: "application/json; charset=utf-8",
  css: "text/css; charset=utf-8",
  csv: "text/csv; charset=utf-8",
  log: "text/plain; charset=utf-8",
};

/** The extensions criterion 3 sandboxes: a script in either can run in
 * a browser that opens it, html as itself and svg embedded as an
 * image or opened directly (both can carry `<script>`). */
const SHOWCASE_SANDBOXED_EXTENSIONS: ReadonlySet<string> = new Set([
  "html",
  "htm",
  "svg",
]);

function showcaseExtension(path: string): string {
  const i = path.lastIndexOf(".");
  return i === -1 ? "" : path.slice(i + 1).toLowerCase();
}

function showcaseContentType(path: string): string {
  return (
    SHOWCASE_CONTENT_TYPES[showcaseExtension(path)] ??
    "application/octet-stream"
  );
}

function showcaseDirOf(path: string): string {
  const i = path.lastIndexOf("/");
  return i === -1 ? "" : path.slice(0, i);
}

/** Whether `path` is one this task's showcase may serve (P5-N056,
 * criteria 2 and 4): one of its own entries, or a sibling in the same
 * folder as one of them, so a report may show its own pictures. */
function showcasePathServable(
  entries: readonly ShowcaseEntry[],
  path: string,
): boolean {
  return entries.some(
    (e) => e.path === path || showcaseDirOf(e.path) === showcaseDirOf(path),
  );
}

/** How long a project's version answers from memory before it reads
 * the repository again (section 3: several tabs cost one read).
 * Paired with `appScript.ts`'s `POLL_MS` so a commit shows within
 * about five seconds (P5-N002, criterion 1). */
export const VERSION_CACHE_MS = 2_000;

/** A project resolved against the deployment's list, or the response
 * to send instead (P2-N057): `misconfigured` when the list itself is
 * bad (RU-013), `not_found` for an `owner`/`repo` outside it. Neither
 * case reads a project or mints a token (the plan's criterion 3). */
type ProjectResolution =
  | { ok: true; project: Project; projects: Project[] }
  | { ok: false; status: 404 | 500; message: string };

export function registerViewRoutes(app: Hono, options: ViewOptions = {}): void {
  const now = options.now ?? (() => new Date());
  const cache = new ShaPathCache();
  const versionCache = new Map<string, { sha: string; at: number }>();

  // The kept reading (node P2-N294, plan §2, specification §2): the
  // last reading a live page was answered from, per project — this
  // router's own closure, beside `cache` and `versionCache` above,
  // never a module singleton, because `src/lambda.ts` builds the app
  // once per warm container (`createApp()` at module load) and this
  // closure's lifetime is already that warm container's; a module
  // singleton would instead carry one test's own `createApp()`
  // reading into the next test's, which never happens here since
  // each test's own call gets a fresh, empty `keptReadings`.
  interface KeptReading {
    resolvedRef: string;
    sha: string;
    takenAt: string;
    /** Content by path, at `sha`, holding its own copy rather than a
     * reference into `cache` (`ShaPathCache`'s 32-entry eviction must
     * never be able to empty this): `null` names a path confirmed
     * absent there (a 404), distinct from a path never read. */
    files: Map<string, string | null>;
    checks?: { state: string; failing: string[] } | null;
    /** Whether a checks attempt was ever folded in, regardless of its
     * own value: `checksOf` itself can legitimately answer `undefined`
     * (no checks client at all), which `checks !== undefined` alone
     * cannot tell apart from "never asked for" — this flag is the
     * real completeness signal `liveOrKeptRead` reads. */
    checksRead: boolean;
    pullRequests: Map<string, PullRequestPanelInfo>;
  }
  const keptReadings = new Map<string, KeptReading>();

  function keptReadingKey(owner: string, repo: string): string {
    return `${owner}/${repo}`;
  }

  function belowViewThreshold(): boolean {
    return isGithubAllowanceLow(VIEW_LOW_ALLOWANCE_SHARE);
  }

  /** Folds a live read's own result into the project's kept reading
   * (criterion 9): a different SHA than the one already held wipes
   * every field not given here, so the reading never names a SHA
   * whose content it does not hold; the same SHA merges the new
   * fields in instead, so the tree page's own read and a node panel's
   * pull-request read, taken moments apart at one unchanged commit,
   * build up one complete reading rather than each overwriting the
   * other's half. Called after every successful live read, whether or
   * not the allowance is low right now (criterion 9 says "every page
   * answered from a live read", not only a below-threshold one), so a
   * reading is already warm by the time the allowance crosses the
   * threshold. Never called by the version route (criterion 10).  */
  function mergeKeptReading(
    owner: string,
    repo: string,
    patch: {
      resolvedRef: string;
      sha: string;
      files?: ReadonlyMap<string, string | null>;
      /** Present (even as `undefined`'s own carrier, `checksRead:
       * true`) exactly when a checks attempt was made this call. */
      checks?: { state: string; failing: string[] } | null;
      checksRead?: boolean;
      pullRequests?: ReadonlyMap<string, PullRequestPanelInfo>;
    },
  ): void {
    const key = keptReadingKey(owner, repo);
    const existing = keptReadings.get(key);
    const base: KeptReading =
      existing && existing.sha === patch.sha
        ? existing
        : {
            resolvedRef: patch.resolvedRef,
            sha: patch.sha,
            takenAt: now().toISOString(),
            files: new Map(),
            checksRead: false,
            pullRequests: new Map(),
          };
    if (patch.files) {
      for (const [path, content] of patch.files) base.files.set(path, content);
    }
    if (patch.checksRead) {
      base.checksRead = true;
      base.checks = patch.checks;
    }
    if (patch.pullRequests) {
      for (const [ref, info] of patch.pullRequests)
        base.pullRequests.set(ref, info);
    }
    base.resolvedRef = patch.resolvedRef;
    base.takenAt = now().toISOString();
    keptReadings.set(key, base);
  }

  /** The deployment's served project list, from the resolution the
   * top-level middleware already put on the request scope (node
   * P6-N087, specification §3) — never `loadProjectList` itself any
   * more. `undefined` (no resolution reached the scope at all) is
   * named the same way a misconfigured list is, and, as `httpApp.ts`'s
   * own `resolveProject` does, names `routePath`: a route under
   * `isViewPath` that `needsProjectList` somehow missed would
   * otherwise fall back to nothing silently. */
  function projectList(
    routePath: string,
  ): { ok: true; projects: Project[] } | { ok: false; missing: string[] } {
    const resolved = getRequestProjectList();
    if (!resolved) {
      return {
        ok: false,
        missing: [
          `the deployment's project list was not resolved for this request (route ${routePath})`,
        ],
      };
    }
    if (!resolved.ok) return { ok: false, missing: resolved.missing };
    return { ok: true, projects: [...resolved.list.projects] };
  }

  function resolveProject(
    owner: string,
    repo: string,
    routePath: string,
  ): ProjectResolution {
    const resolved = getRequestProjectList();
    if (!resolved) {
      return {
        ok: false,
        status: 500,
        message: `the deployment's project list was not resolved for this request (route ${routePath})`,
      };
    }
    if (!resolved.ok) {
      return {
        ok: false,
        status: 500,
        message: `the deployment's project list is misconfigured: ${resolved.missing.join("; ")}`,
      };
    }
    const project = findProject(resolved.list.projects, owner, repo);
    if (!project) {
      const suffix =
        resolved.list.source === "file"
          ? ` (the list is ${PROJECTS_PATH} in ${projectId(resolved.list.anchor)}, read at ${resolved.list.sha})`
          : "";
      return {
        ok: false,
        status: 404,
        message: `${owner}/${repo} is not a project this deployment serves${suffix}`,
      };
    }
    return { ok: true, project, projects: [...resolved.list.projects] };
  }

  /** The deployment's anchor (node P6-N087, specification §4): the
   * repository `orchestration/projects.json` is read from, always
   * served — never the resolved list's own first item, which the
   * file's own order could otherwise move. For the old single-project
   * paths this node redirects (P2-N054, criterion 3). */
  function firstProject(routePath: string): ProjectResolution {
    const resolved = getRequestProjectList();
    if (!resolved) {
      return {
        ok: false,
        status: 500,
        message: `the deployment's project list was not resolved for this request (route ${routePath})`,
      };
    }
    if (!resolved.ok) {
      return {
        ok: false,
        status: 500,
        message: `the deployment's project list is misconfigured: ${resolved.missing.join("; ")}`,
      };
    }
    return {
      ok: true,
      project: resolved.list.anchor,
      projects: [...resolved.list.projects],
    };
  }

  function overrideFor(
    owner: string,
    repo: string,
  ): ProjectOverride | undefined {
    return options.projects?.find((p) => p.owner === owner && p.repo === repo);
  }

  const projectReader = (owner: string, repo: string): CommitReader =>
    overrideFor(owner, repo)?.reader ??
    options.reader ??
    getDefaultCommitReader(owner, repo);

  const projectWriterFn = (owner: string, repo: string): GitWriter =>
    overrideFor(owner, repo)?.writer ??
    options.writer ??
    getDefaultGitWriter(owner, repo);

  /** The version marker (node P2-N025, C3): `undefined` for an
   * unconfigured deployment, same as `getDefaultVersionMarker` itself
   * (src/marker/default.ts) — every caller here already treats
   * `undefined` as "serve/write no marker". */
  const projectMarkerFn = (
    owner: string,
    repo: string,
  ): VersionMarker | undefined =>
    overrideFor(owner, repo)?.marker ??
    options.marker ??
    getDefaultVersionMarker();

  /** The held state's writer (node P2-N025, C4; P2-N219): `undefined`
   * exactly when `options.held` is, since this module builds no
   * default of its own — `ViewOptions.held`'s doc comment says why
   * (V6/V17). */
  const projectHeldFn = (
    owner: string,
    repo: string,
  ): HeldStateWriter | undefined =>
    overrideFor(owner, repo)?.held ?? options.held;

  /** The store a route writes through. `c`, when a route handler gives
   * it, lets a production write's own retry budget (P2-N176, criteria
   * 1 and 3) see this request's remaining Lambda time, exactly as the
   * MCP endpoint's writes already do (src/httpApp.ts); a route with
   * nothing to write — every `GET` here — passes none, same as before
   * this node. `held` (P2-N219) makes a write through these routes
   * take a held-state version exactly as a tool write does, through
   * the same `StateStore.write` (src/model/store.ts) — never built
   * here (V6/V17; `ViewOptions.held`'s doc comment). */
  const projectStoreFn = (
    owner: string,
    repo: string,
    c?: Context,
  ): StateStore =>
    overrideFor(owner, repo)?.store ??
    options.store ??
    new StateStore({
      reader: projectReader(owner, repo),
      writer: projectWriterFn(owner, repo),
      now,
      marker: projectMarkerFn(owner, repo),
      held: projectHeldFn(owner, repo),
      heldStateMode: options.heldStateMode ?? readHeldStateMode(),
      getRemainingTimeMs:
        options.getRemainingTimeMs ?? (c ? remainingTimeMs(c) : undefined),
    });

  /** The project's merge rule setting at a commit, for rendering only
   * (which lifecycle actions a node page or panel offers): best-effort,
   * since a page render must not break over it — an unreadable or
   * malformed setting answers undefined, under-reporting a deferral at
   * worst (P6-N008, "The effective rule"). The write routes resolve it
   * themselves, unswallowed, where the answer gates what a click does. */
  const bestEffortMergeRuleSetting = async (
    owner: string,
    repo: string,
    sha: string,
  ): Promise<MergeRule | undefined> => {
    try {
      return parseMergeRuleSetting(
        await projectStoreFn(owner, repo).readSettingsAt(sha),
      );
    } catch {
      return undefined;
    }
  };

  /** The project's task-liveness setting at a commit (P2-N272), for
   * rendering an open task's deadline only: best-effort, the same
   * reason `bestEffortMergeRuleSetting` above is — an unreadable
   * setting answers the disabled default (the 24-hour cap alone),
   * never breaking the page. Takes the page's own reader directly
   * (`readSettingsText`, as `parseMeasureSettings` above already
   * does), not `projectStoreFn`: that builds a `StateStore` with a
   * writer this read never needs. */
  const bestEffortTaskLivenessSettings = async (
    reader: CommitReader,
    sha: string,
  ): Promise<TaskLivenessSettings> => {
    try {
      return parseTaskLivenessSettings(await readSettingsText(reader, sha));
    } catch {
      return DISABLED_TASK_LIVENESS_SETTINGS;
    }
  };

  /** The same best-effort reading as `bestEffortMergeRuleSetting`
   * above, but over settings text `liveOrKeptRead` answered from the
   * kept reading (node P2-N294): never its own fetch, so a node page
   * or panel answered from the reading needs no second, uncached read
   * of `orchestration/orchestrator.json` at the same SHA on top of the
   * one its own primary read already did. Used only when
   * `read.fromReading` is true — a live read the reading could not
   * answer (cold, or at or above the threshold) and an explicit `ref`
   * both keep calling the fetch-based function above, unchanged by
   * this node (criteria 5 and 13): `fromReading`, not `requestedRef
   * === undefined`, is the only correct test — the two agree below
   * the threshold once warm, but not above it or on a cold read. */
  function mergeRuleSettingFromText(
    text: string | null,
  ): MergeRule | undefined {
    try {
      return parseMergeRuleSetting(text);
    } catch {
      return undefined;
    }
  }

  /** The live-path counterpart of `bestEffortTaskLivenessSettings`
   * above, over settings text already in hand — same reasoning as
   * `mergeRuleSettingFromText`. */
  function taskLivenessSettingsFromText(
    text: string | null,
  ): TaskLivenessSettings {
    try {
      return parseTaskLivenessSettings(text);
    } catch {
      return DISABLED_TASK_LIVENESS_SETTINGS;
    }
  }

  /** Whether the node panel's merge-rule and task-liveness settings
   * can be answered from the kept reading, with no GitHub call (node
   * P2-N294, rework T1273): unlike the node page and the tree page,
   * the panel's own primary read (`liveOrKeptRead` below) never asks
   * for settings — folding a live settings fetch into it just to warm
   * the reading cost the panel an `orchestrator.json` read above the
   * threshold it never made before this node (T1269's finding:
   * criterion 5, four reads before this node, five at that round's
   * head). Below the threshold, once some read — another route's or
   * `panelSettingsLive` below, warming on the panel's own behalf — has
   * already put this SHA's settings text in the reading, the panel
   * reuses it here with no fetch of its own; otherwise `undefined`
   * tells the caller to read exactly as it did before this node. */
  function panelSettingsFromReading(
    owner: string,
    repo: string,
    live: boolean,
    sha: string,
  ): string | null | undefined {
    if (!live || !belowViewThreshold()) return undefined;
    const kept = keptReadings.get(keptReadingKey(owner, repo));
    if (!kept || kept.sha !== sha || !kept.files.has(SETTINGS_PATH)) {
      return undefined;
    }
    markAnsweredFromReading();
    return kept.files.get(SETTINGS_PATH) ?? null;
  }

  /** The panel's own fallback when `panelSettingsFromReading` above
   * answers `undefined` (cold, above the threshold, or an explicit
   * `ref`): the same two reads the panel always made before node
   * P2-N294 — `bestEffortMergeRuleSetting` (`projectStoreFn`) for the
   * merge rule, then a direct `readSettingsText` for task liveness,
   * in that order — never a third, so criterion 5 holds exactly. A
   * live read's raw text (already paid for by the task-liveness read)
   * also warms the kept reading's `SETTINGS_PATH` at no call of its
   * own: the one place settings ever enter the reading on the panel's
   * own behalf, so a panel visited on its own (never a tree or node
   * page) still warms itself, and a later visit below the threshold
   * answers from `panelSettingsFromReading` with no fetch at all. */
  async function panelSettingsLive(
    owner: string,
    repo: string,
    source: CommitReader,
    sha: string,
    resolvedRef: string,
    live: boolean,
  ): Promise<{
    setting: MergeRule | undefined;
    taskLivenessSettings: TaskLivenessSettings;
  }> {
    const setting = await bestEffortMergeRuleSetting(owner, repo, sha);
    let text: string | null | undefined;
    try {
      text = await readSettingsText(source, sha);
    } catch {
      text = undefined;
    }
    const taskLivenessSettings =
      text === undefined
        ? DISABLED_TASK_LIVENESS_SETTINGS
        : taskLivenessSettingsFromText(text);
    if (live && text !== undefined) {
      mergeKeptReading(owner, repo, {
        resolvedRef,
        sha,
        files: new Map([[SETTINGS_PATH, text]]),
      });
    }
    return { setting, taskLivenessSettings };
  }

  /** The marker's presigned URL for a live page (node P2-N025, C3),
   * or `undefined` with nothing read or written: no marker configured
   * for this project, or minting the URL failed — either way the
   * page still renders, and its script polls
   * `/view/<owner>/<repo>/version` instead (src/view/appScript.ts),
   * exactly as every page did before this node. */
  async function markerUrlFor(
    owner: string,
    repo: string,
  ): Promise<string | undefined> {
    const marker = projectMarkerFn(owner, repo);
    if (!marker) return undefined;
    try {
      return await marker.presignedUrl(owner, repo);
    } catch (err) {
      await recordServiceError(
        (message, buildLine) =>
          projectStoreFn(owner, repo).appendJournalLine(message, buildLine),
        "marker-presign",
        err,
        { project: `${owner}/${repo}` },
      );
      return undefined;
    }
  }

  const projectPullRequestsFn = (owner: string, repo: string): PullRequests =>
    overrideFor(owner, repo)?.pullRequests ??
    options.pullRequests ??
    getDefaultPullRequests(owner, repo);

  const projectPullRequestDetailsFn = (
    owner: string,
    repo: string,
  ): PullRequestDetails =>
    overrideFor(owner, repo)?.pullRequestDetails ??
    options.pullRequestDetails ??
    getDefaultPullRequestDetails(owner, repo);

  /** The showcase file reader (P5-N056): not keyed by the project's
   * own `owner`/`repo` the way the functions above are — a showcase's
   * files live wherever its task's pull request opened, read by
   * `owner`/`repo` on each call instead (showcaseFiles.ts). */
  const showcaseFilesFn = (owner: string, repo: string): ShowcaseFileReader =>
    overrideFor(owner, repo)?.showcaseFiles ??
    options.showcaseFiles ??
    getDefaultShowcaseFiles();

  /** The node panel's link for one showcase entry (P5-N056): `undefined`
   * when the view token itself is unreadable, which `configGuard`
   * already refused the whole request over before any page runs this
   * far, so that is only ever defence in depth here. */
  function showcaseLinkFor(
    owner: string,
    repo: string,
  ): ((taskId: string, path: string) => string) | undefined {
    const config = loadViewTokenConfig();
    if (!config.ok) return undefined;
    return (taskId: string, path: string): string =>
      showcaseLinkPath(
        config.viewToken,
        owner,
        repo,
        taskId,
        path,
        nowSeconds(now),
      );
  }

  /** A node's own pull requests, read the same way a verify claim's
   * answer reads them (P2-N087), for the node panel's tasks section
   * (P5-N036, criterion 3). `undefined` when the node carries none, so
   * no GitHub read is added to a page that shows no pull request
   * (criterion 4). A failure to read never throws: every ref is named
   * unreadable instead, with why (criterion 3). */
  async function pullRequestPanelInfo(
    owner: string,
    repo: string,
    state: State,
    nodeId: string,
  ): Promise<PullRequestPanelInfo[] | undefined> {
    const refs = pullRequestsOf(state, nodeId);
    if (refs.length === 0) return undefined;
    let answer: PullRequestDetailsAnswer;
    try {
      answer = await projectPullRequestDetailsFn(owner, repo).describe(refs);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      answer = {
        readable: [],
        unreadable: refs.map((ref) => ({ ref, reason })),
      };
    }
    const byRef = new Map(answer.readable.map((d) => [d.ref, d]));
    const unreadableByRef = new Map(
      answer.unreadable.map((u) => [u.ref, u.reason]),
    );
    return refs.map((ref): PullRequestPanelInfo => {
      const reason = unreadableByRef.get(ref);
      if (reason !== undefined) {
        return {
          ref,
          reason,
          open: false,
          merged: false,
          blockedWhy: null,
          checks: [],
        };
      }
      const detail = byRef.get(ref);
      if (!detail) {
        return {
          ref,
          reason: "GitHub named it neither readable nor unreadable",
          open: false,
          merged: false,
          blockedWhy: null,
          checks: [],
        };
      }
      return {
        ref,
        reason: null,
        open: detail.open,
        merged: detail.merged,
        blockedWhy: detail.merged
          ? null
          : !detail.open
            ? "it was closed without merging"
            : mergeableStateReason(detail.mergeableState),
        checks: detail.checks,
      };
    });
  }

  /** The live path's own wrapper over `pullRequestPanelInfo` above
   * (node P2-N294, criterion 3): used only by the node panel route,
   * never by the write answer (criterion 12), which always calls
   * `pullRequestPanelInfo` directly. Below the threshold, answers from
   * the kept reading when it already holds every one of this node's
   * refs at `page`'s own SHA, with no GitHub call; otherwise reads
   * live exactly as `pullRequestPanelInfo` does and folds the result
   * into the kept reading by ref, so a later page for the same or
   * another node, at the same unchanged commit, can reuse what this
   * one just read. */
  async function pullRequestPanelInfoCached(
    owner: string,
    repo: string,
    state: State,
    nodeId: string,
    live: boolean,
    page: PageFiles,
  ): Promise<PullRequestPanelInfo[] | undefined> {
    const refs = pullRequestsOf(state, nodeId);
    if (refs.length === 0) return undefined;
    if (live && belowViewThreshold()) {
      const kept = keptReadings.get(keptReadingKey(owner, repo));
      if (
        kept &&
        kept.sha === page.sha &&
        refs.every((ref) => kept.pullRequests.has(ref))
      ) {
        markAnsweredFromReading();
        return refs.map((ref) => kept.pullRequests.get(ref)!);
      }
    }
    const answer = await pullRequestPanelInfo(owner, repo, state, nodeId);
    if (live && answer) {
      mergeKeptReading(owner, repo, {
        resolvedRef: page.resolvedRef,
        sha: page.sha,
        pullRequests: new Map(answer.map((info) => [info.ref, info])),
      });
    }
    return answer;
  }

  // Lazy, like the functions above: building the default runtime
  // touches GitHub App configuration, and a deployment missing it, or
  // a test with neither `fire` nor a working project, must still serve
  // every other route rather than throw out of a write that already
  // committed.
  /** The mailbox comment client for one repository (P5-N051): a
   * project's own override first, then the deployment-wide test
   * override, then the App — the same fallback order `fireRuntimeFn`
   * gives its own runtime. The mailbox named by a "Discuss with the
   * assistant" click can be in any repository, not necessarily this
   * view's own project, so this is keyed by the mailbox's own
   * `owner`/`repo`, read off the registered ref, not the page's. */
  function mailboxCommentsFn(owner: string, repo: string): MailboxComments {
    const override = overrideFor(owner, repo)?.mailboxComments;
    if (override) return override;
    if (options.mailboxComments) return options.mailboxComments(owner, repo);
    return getDefaultMailboxComments(owner, repo);
  }

  /** The `rerun-failed-run` operation's dispatcher for one repository
   * (node P2-N234): a project's own override first, then the
   * deployment-wide test override, then the App. */
  function rerunFailedRunFn(owner: string, repo: string): RerunFailedRun {
    const override = overrideFor(owner, repo)?.rerunFailedRun;
    if (override) return override;
    if (options.rerunFailedRun) return options.rerunFailedRun(owner, repo);
    return getDefaultRerunFailedRun(owner, repo);
  }

  function fireRuntimeFn(owner: string, repo: string): FireRuntime | undefined {
    const override = overrideFor(owner, repo)?.fire;
    if (override) return override;
    if (options.fire) return options.fire;
    try {
      return defaultFireRuntime({ owner, repo }, now);
    } catch {
      return undefined;
    }
  }

  /** Runs the fire check after the view's own write, exactly as
   * `src/stateTools.ts`'s `checkFire` does after a session's tool
   * call (design 1: these are writes too), against the one project the
   * write landed in (P2-N057, criterion 5). Never lets a fire-check
   * failure affect the write that already committed.
   *
   * Skipped first when GitHub's allowance is low (node P2-N179,
   * criterion 3, "the view's background reads are skipped first"): no
   * GitHub call of its own, the skip is only noted in memory and
   * journalled on a later write (`checkSkip.ts`). */
  const checkFire = async (owner: string, repo: string): Promise<void> => {
    const runtime = fireRuntimeFn(owner, repo);
    if (!runtime) return;
    const store = projectStoreFn(owner, repo);
    if (isGithubAllowanceLow()) {
      recordSkippedCheck("fire", "github-rate-limit-low", runtime.now());
      return;
    }
    await flushPendingCheckSkips(store);
    let preRead: FireCheckPreRead | null = null;
    try {
      preRead = await runFireCheck(store, runtime, { session: VIEW_SESSION });
    } catch (err) {
      await recordServiceError(
        (message, buildLine) => store.appendJournalLine(message, buildLine),
        "fire-check",
        err,
        { project: `${owner}/${repo}` },
      );
    }
    // The merge watch (P2-N080): its own export, run at this same
    // place, guarded on its own and never behind the fire settings'
    // `enabled` (F7). `preRead` saves this check its own head
    // resolution and state read when the fire check above left one
    // (P2-N179, criterion 2).
    try {
      await runMergeWatchCheck(
        store,
        runtime,
        { session: VIEW_SESSION },
        undefined,
        preRead ?? undefined,
      );
    } catch (err) {
      await recordServiceError(
        (message, buildLine) => store.appendJournalLine(message, buildLine),
        "merge-watch-check",
        err,
        { project: `${owner}/${repo}` },
      );
    }
    // The after-merge tool point's own lazy verdict read (P6-N007,
    // child A4): run at this same place, beside the merge watch.
    try {
      await runAfterMergeToolCheck(
        store,
        runtime,
        { session: VIEW_SESSION },
        preRead ?? undefined,
      );
    } catch (err) {
      await recordServiceError(
        (message, buildLine) => store.appendJournalLine(message, buildLine),
        "after-merge-tool-check",
        err,
        { project: `${owner}/${repo}` },
      );
    }
  };

  /** The commit's check status, or null when it cannot be read: the
   * page is shown either way. A test that injects a reader and no
   * check reader gets none. */
  async function checksOf(
    source: CommitReader,
    sha: string,
  ): Promise<{ state: string; failing: string[] } | null | undefined> {
    const override = overrideFor(source.owner, source.repo)?.checks;
    if (
      override === undefined &&
      options.checks === undefined &&
      options.reader !== undefined
    ) {
      return undefined;
    }
    try {
      const checks =
        override ??
        options.checks ??
        getDefaultCommitChecks(source.owner, source.repo);
      return await checks.summary(source.owner, source.repo, sha);
    } catch {
      return null;
    }
  }

  /** The open `merge-watch-failed` reports at this page's SHA
   * (P2-N080, C2): read from the journal, bounded to the current and
   * previous calendar month as `StateStore.readJournalAt` reads it
   * (P2-N133), joined against the decisions `state` already carries
   * — no GitHub call of its own (criterion 4). Answers none when
   * neither month's file exists yet (nothing has failed yet) or
   * either cannot be read, so the page still renders without the
   * line, as `checksOf` above does for the header (criterion 5). */
  async function readJournalTextOf(
    owner: string,
    repo: string,
    source: CommitReader,
    page: PageFiles,
    live: boolean,
  ): Promise<string | null> {
    const prevPath = journalPathFor(previousMonth(now()));
    const curPath = journalPathFor(now());
    // Below the threshold, both journal months come from the kept
    // reading too (criterion 2), not just `ShaPathCache`: a reading
    // only lacking the current month (the calendar ticked over since
    // it was taken, at the same SHA) falls through to a live read
    // below, same as a reading missing anything else asked for.
    if (live && belowViewThreshold()) {
      const kept = keptReadings.get(keptReadingKey(owner, repo));
      if (
        kept &&
        kept.sha === page.sha &&
        kept.files.has(prevPath) &&
        kept.files.has(curPath)
      ) {
        markAnsweredFromReading();
        return (
          (kept.files.get(prevPath) ?? "") + (kept.files.get(curPath) ?? "")
        );
      }
    }
    try {
      const previous = await readOptionalAtPageSha(
        source,
        cache,
        page,
        prevPath,
      );
      const current = await readOptionalAtPageSha(source, cache, page, curPath);
      if (live) {
        mergeKeptReading(owner, repo, {
          resolvedRef: page.resolvedRef,
          sha: page.sha,
          files: new Map([
            [prevPath, previous ?? null],
            [curPath, current ?? null],
          ]),
        });
      }
      return (previous ?? "") + (current ?? "");
    } catch {
      return null;
    }
  }

  function failedWatchesFrom(
    journalText: string | null,
    state: State | null,
  ): FailedWatch[] {
    if (state === null || journalText === null) return [];
    return openFailedWatches(journalText, state.decisions);
  }

  /** The nodes a standing deployment wait's head commit matches
   * (P5-N096 child B, D592): every `merge-watch` line's own node,
   * open or closed, named by an open `deployment-wait` line's sha —
   * fed to `buildSkeleton` and the tree page so the needs-you mark and
   * count reuse, rather than add to, the node's own class. */
  function waitingNodeIdsFrom(journalText: string | null): Set<string> {
    if (journalText === null) return new Set();
    const ids = openWaitsFromJournal(journalText)
      .filter((w): w is typeof w & { node: string } => w.node !== null)
      .map((w) => w.node);
    return new Set(ids);
  }

  /** A node's own live watches (P5-N043, criterion 11), from the same
   * journal text `failedWatchesFrom` already read for this page (one
   * read, not two, since `readJournalTextOf`'s own cache does not
   * cover a 404'd previous-month file): nothing when `journalText` is
   * null (the journal could not be read) or empty. */
  function liveWatchesOf(
    journalText: string | null,
    nodeId: string,
  ): LiveWatch[] {
    if (journalText === null) return [];
    return liveWatchesForNode(parseWatchJournal(journalText), nodeId, now());
  }

  // Headers first, so every `/view` response carries them, refusals
  // and errors included (V11). `connect-src` widens by one origin
  // (node P2-N025, C3) only when a marker bucket is configured: the
  // live script's own fetch of the presigned marker URL names that
  // bucket's host, not this response's own origin.
  const securityHeaders: MiddlewareHandler = async (c, next) => {
    if (!isViewPath(c.req.path) || SHOWCASE_FILE.test(c.req.path)) {
      return next();
    }
    await next();
    const markerOrigin = defaultMarkerOrigin();
    const headers = viewSecurityHeaders(
      markerOrigin === undefined ? [] : [markerOrigin],
    );
    for (const [name, value] of Object.entries(headers)) {
      c.res.headers.set(name, value);
    }
  };

  // Only GET, and POST on the sign-in and write paths (V17). A POST
  // from another site is refused.
  const methodGuard: MiddlewareHandler = async (c, next) => {
    if (!isViewPath(c.req.path)) return next();
    const allowed =
      c.req.path === SIGN_IN_PATH
        ? ["GET", "POST"]
        : acceptsPost(c.req.path)
          ? ["POST"]
          : ["GET"];
    if (!allowed.includes(c.req.method)) {
      c.header("Allow", allowed.join(", "));
      return simplePage(
        c,
        "Method not allowed",
        `${c.req.method} is not accepted here. Nothing changed.`,
        405,
      );
    }
    if (c.req.method === "POST") {
      const site = c.req.header("Sec-Fetch-Site");
      // The host the request was made to, as the adapter built the URL
      // (on Lambda, the API's domain name): a `Host` header does not
      // survive every conversion to a Request.
      const origin = c.req.header("Origin");
      const host = new URL(c.req.url).host;
      let originHost: string | undefined;
      if (origin !== undefined && origin !== "null") {
        try {
          originHost = new URL(origin).host;
        } catch {
          originHost = "";
        }
      }
      const crossSite =
        (site !== undefined && site !== "same-origin" && site !== "none") ||
        (originHost !== undefined && originHost !== host);
      if (crossSite) {
        return simplePage(
          c,
          "Refused",
          "This request came from another site. Nothing changed.",
          403,
        );
      }
    }
    return next();
  };

  // An unset view token, or one equal to the MCP bearer token, stops
  // every `/view` route with a 500 naming the misconfiguration (V16).
  const configGuard: MiddlewareHandler = async (c, next) => {
    if (!isViewPath(c.req.path)) return next();
    const config = loadViewTokenConfig();
    if (!config.ok) {
      return simplePage(
        c,
        "The view is not configured",
        `Server misconfigured: ${config.reason}.`,
        500,
      );
    }
    return next();
  };

  // Every route but sign-in requires a valid view cookie (V15).
  const cookieGuard: MiddlewareHandler = async (c, next) => {
    if (
      !isViewPath(c.req.path) ||
      c.req.path === SIGN_IN_PATH ||
      SHOWCASE_FILE.test(c.req.path)
    ) {
      return next();
    }
    const config = loadViewTokenConfig();
    const viewToken = config.ok ? config.viewToken : "";
    const value = getCookie(c, VIEW_COOKIE_NAME);
    if (!config.ok || !verifyViewCookie(viewToken, value, nowSeconds(now))) {
      if (isApiPath(c.req.path)) {
        return c.body(null, 401);
      }
      return c.redirect(SIGN_IN_PATH, 303);
    }
    return next();
  };

  app.use("*", securityHeaders);
  app.use("*", methodGuard);
  app.use("*", configGuard);
  app.use("*", cookieGuard);

  app.get(SIGN_IN_PATH, (c) => htmlResponse(c, signInPage(undefined), 200));

  app.post(SIGN_IN_PATH, async (c) => {
    const config = loadViewTokenConfig();
    if (!config.ok) {
      return simplePage(c, "The view is not configured", config.reason, 500);
    }
    let submitted: string;
    try {
      const form = await c.req.parseBody();
      const token = form.token;
      submitted = typeof token === "string" ? token : "";
    } catch {
      // A body that does not parse carries no token.
      submitted = "";
    }
    if (!submitted || !viewTokenMatches(config.viewToken, submitted)) {
      return htmlResponse(
        c,
        signInPage("That token did not match. No cookie was set."),
        401,
      );
    }
    c.header("Set-Cookie", viewCookieHeader(config.viewToken, nowSeconds(now)));
    return c.redirect("/view", 303);
  });

  app.get(VIEW_APP_SCRIPT_PATH, (c) => {
    c.header("Content-Type", "text/javascript; charset=utf-8");
    return c.body(VIEW_APP_SCRIPT);
  });

  // The project select's own target (node P5-N048, criterion 1): a
  // plain `GET`, so the select's form works with no script. `to`
  // names the chosen project as `owner/repo`; this redirects to its
  // tree, never reading or writing a project's own state.
  app.get(PROJECT_GO_PATH, (c) => {
    const to = c.req.query("to") ?? "";
    const parsed = parseProjectId(to);
    if (!parsed) {
      return simplePage(
        c,
        "No such project",
        `${JSON.stringify(to)} is not "<owner>/<repo>". Nothing was read.`,
        400,
        "/view",
      );
    }
    const resolved = resolveProject(parsed.owner, parsed.repo, c.req.routePath);
    if (!resolved.ok) {
      return simplePage(
        c,
        resolved.status === 500 ? "The view is not configured" : "Not found",
        resolved.message,
        resolved.status,
        "/view",
      );
    }
    return c.redirect(projectPath(parsed.owner, parsed.repo), 302);
  });

  /** The marker's `unexpected` field (node P2-N025, C5), for this
   * fallback route's own answer — read directly, not through the
   * presigned URL the browser uses, since this runs with the
   * function's own credentials already. `undefined` with nothing read
   * when no marker is configured, and on a read failure: either way
   * the version answer still carries a `sha`. */
  async function unexpectedFor(
    owner: string,
    repo: string,
  ): Promise<VersionMarkerData["unexpected"]> {
    const marker = projectMarkerFn(owner, repo);
    if (!marker) return undefined;
    try {
      return (await marker.read(owner, repo))?.unexpected ?? null;
    } catch (err) {
      await recordServiceError(
        (message, buildLine) =>
          projectStoreFn(owner, repo).appendJournalLine(message, buildLine),
        "marker-read",
        err,
        { project: `${owner}/${repo}` },
      );
      return undefined;
    }
  }

  async function versionResponse(
    c: Context,
    owner: string,
    repo: string,
  ): Promise<Response> {
    const key = `${owner}/${repo}`;
    const cached = versionCache.get(key);
    const unexpected = await unexpectedFor(owner, repo);
    if (
      cached !== undefined &&
      now().getTime() - cached.at < VERSION_CACHE_MS
    ) {
      return c.json({ sha: cached.sha, unexpected });
    }
    // Below the threshold, answer the kept reading's own SHA instead
    // of resolving the ref again (node P2-N294, criterion 11): a page
    // answered from the reading then polls the same SHA it was
    // itself answered with, so `applySha` (./appScript.ts) never
    // reloads it against a newer live SHA this container has no
    // allowance left to keep checking for. Never writes `versionCache`
    // or `keptReadings` here (criterion 10) — only the marker's own
    // `unexpected` read above, unaffected, still runs.
    if (belowViewThreshold()) {
      const kept = keptReadings.get(key);
      if (kept) {
        markAnsweredFromReading();
        return c.json({ sha: kept.sha, unexpected });
      }
    }
    let source: CommitReader;
    try {
      source = projectReader(owner, repo);
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : String(err) },
        500,
      );
    }
    try {
      const resolved = await source.resolveRef(undefined);
      versionCache.set(key, { sha: resolved.sha, at: now().getTime() });
      return c.json({ sha: resolved.sha, unexpected });
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : String(err) },
        502,
      );
    }
  }

  // The old, single-project poll (P2-N054), kept answering the first
  // project for a page cached from before this deployment moved
  // (criterion 3); a live page now polls its own project's version
  // (below) instead.
  app.get("/view/version", async (c) => {
    const first = firstProject(c.req.routePath);
    if (!first.ok) return c.json({ error: first.message }, first.status);
    return versionResponse(c, first.project.owner, first.project.repo);
  });

  app.get("/view/:owner/:repo/version", async (c) => {
    const owner = c.req.param("owner");
    const repo = c.req.param("repo");
    const resolved = resolveProject(owner, repo, c.req.routePath);
    if (!resolved.ok)
      return c.json({ error: resolved.message }, resolved.status);
    return versionResponse(c, owner, repo);
  });

  /** One live-or-kept read's own answer: `fromReading` decides the
   * age line and the measurement this node records (criteria 4 and
   * 16), and is also the one correct test for whether a settings-text
   * reuse is safe (`mergeRuleSettingFromText`,
   * `taskLivenessSettingsFromText` above) — never `requestedRef ===
   * undefined` on its own, which is also true above the threshold and
   * on a cold read, where `liveOrKeptRead` did not answer from the
   * reading and the fetch-based settings functions must still run
   * (criterion 5). */
  interface LiveOrKeptRead {
    page: PageFiles;
    /** Only present when `opts.includeChecks`. */
    checks?: { state: string; failing: string[] } | null;
    /** Only read when `opts.includeSettings`; null when the file is
     * absent at this SHA. */
    settingsText: string | null;
    fromReading: boolean;
    /** The kept reading's own `takenAt`, only when `fromReading` —
     * `page.fetchedAt` is this request's own serving time, not the
     * age `pageHeader`'s reading-age line (criterion 4) needs. */
    takenAt?: string;
  }

  /**
   * The one gateway a live page's primary read goes through (node
   * P2-N294, criteria 2, 3, 7, 8, 9, 13): at an explicit `ref`,
   * unchanged from before this node — `readPageFiles` (+ `checksOf`,
   * `readSettingsText` as asked), through `ShaPathCache`, never
   * touching `keptReadings` at all. Live (`requestedRef === undefined`)
   * below the threshold with a kept reading that already covers
   * everything asked for answers from it, with no GitHub call at all,
   * and marks the request scope (criterion 15); otherwise it reads
   * live exactly as today and folds the result into the kept reading
   * for next time.
   */
  async function liveOrKeptRead(
    owner: string,
    repo: string,
    source: CommitReader,
    requestedRef: string | undefined,
    opts: { includeChecks: boolean; includeSettings: boolean },
  ): Promise<LiveOrKeptRead> {
    if (requestedRef !== undefined) {
      const page = await readPageFiles(
        source,
        cache,
        requestedRef,
        [STATE_PATH],
        now,
      );
      const checks = opts.includeChecks
        ? await checksOf(source, page.sha)
        : undefined;
      const settingsText = opts.includeSettings
        ? await readSettingsText(source, page.sha)
        : null;
      return { page, checks, settingsText, fromReading: false };
    }
    if (belowViewThreshold()) {
      const kept = keptReadings.get(keptReadingKey(owner, repo));
      if (
        kept &&
        kept.files.has(STATE_PATH) &&
        (!opts.includeSettings || kept.files.has(SETTINGS_PATH)) &&
        (!opts.includeChecks || kept.checksRead)
      ) {
        markAnsweredFromReading();
        const page: PageFiles = {
          resolvedRef: kept.resolvedRef,
          sha: kept.sha,
          fetchedAt: now().toISOString(),
          files: new Map([[STATE_PATH, kept.files.get(STATE_PATH)!]]),
        };
        return {
          page,
          checks: opts.includeChecks ? kept.checks : undefined,
          settingsText: opts.includeSettings
            ? (kept.files.get(SETTINGS_PATH) ?? null)
            : null,
          fromReading: true,
          takenAt: kept.takenAt,
        };
      }
    }
    const page = await readPageFiles(
      source,
      cache,
      undefined,
      [STATE_PATH],
      now,
    );
    const checks = opts.includeChecks
      ? await checksOf(source, page.sha)
      : undefined;
    const settingsText = opts.includeSettings
      ? await readSettingsText(source, page.sha)
      : null;
    const files = new Map<string, string | null>([
      [STATE_PATH, page.files.get(STATE_PATH)!],
    ]);
    if (opts.includeSettings) files.set(SETTINGS_PATH, settingsText);
    mergeKeptReading(owner, repo, {
      resolvedRef: page.resolvedRef,
      sha: page.sha,
      files,
      checks,
      checksRead: opts.includeChecks,
    });
    return { page, checks, settingsText, fromReading: false };
  }

  /** Reads the state file at the requested ref, or answers the error
   * page. */
  async function statePage(
    c: Context,
    owner: string,
    repo: string,
    requestedRef: string | undefined,
    selfPath: string,
    projects: readonly Project[],
  ): Promise<
    | {
        ok: true;
        source: CommitReader;
        page: PageFiles;
        commit: PageCommit;
        /** The page's own `orchestration/orchestrator.json` text, for
         * a caller that would otherwise read it again (node P2-N294,
         * §5): null at an explicit `ref` (never read for this)  and
         * when the file is absent at this SHA. */
        settingsText: string | null;
        /** Whether this page's primary read was answered from the
         * kept reading rather than a live call (node P2-N294,
         * criterion 5 rework): a caller must key its own reuse of
         * `settingsText` off this, never off `requestedRef ===
         * undefined` — a live read that was not answered from the
         * reading (cold, or at or above the threshold) still owes the
         * fetch-based settings functions their original call. */
        fromReading: boolean;
      }
    | { ok: false; response: Response }
  > {
    let source: CommitReader;
    try {
      source = projectReader(owner, repo);
    } catch (err) {
      return {
        ok: false,
        response: errorPage(
          c,
          err,
          requestedRef,
          { owner, repo },
          now,
          selfPath,
          projects,
        ),
      };
    }
    try {
      const read = await liveOrKeptRead(owner, repo, source, requestedRef, {
        includeChecks: true,
        includeSettings: requestedRef === undefined,
      });
      const commit = pageCommit(source, requestedRef, read.page);
      if (read.checks !== undefined) commit.checks = read.checks;
      // The marker URL (node P2-N025, C3) only on a live page: a page
      // pinned to a named ref never polls (data-live="false"), so it
      // needs no URL to poll with.
      if (requestedRef === undefined) {
        const markerUrl = await markerUrlFor(owner, repo);
        if (markerUrl !== undefined) commit.markerUrl = markerUrl;
        // The focus post path (P6-N011, "The time the view was in
        // focus") only on a live page whose project turned the tier
        // on: a page pinned to a named ref posts nothing, and neither
        // does one the owner has not configured.
        const measureSettings = await parseMeasureSettings(read.settingsText);
        if (measureSettings.focus.enabled) {
          commit.focusPostPath = focusPostPath(owner, repo);
          commit.focusBucketMinutes = measureSettings.focus.bucketMinutes;
        }
        // The reading-age line (criteria 4 and 5): only when this
        // page was actually answered from the kept reading.
        if (read.fromReading) commit.readingTakenAt = read.takenAt;
      }
      return {
        ok: true,
        source,
        page: read.page,
        commit,
        settingsText: read.settingsText,
        fromReading: read.fromReading,
      };
    } catch (err) {
      return {
        ok: false,
        response: errorPage(
          c,
          err,
          requestedRef,
          source,
          now,
          selfPath,
          projects,
        ),
      };
    }
  }

  /** The commit a page was redirected to after a write, when the
   * query names one. */
  function committedQuery(c: Context): string | undefined {
    const value = c.req.query("committed");
    return value !== undefined && SHA.test(value) ? value : undefined;
  }

  /** The index (P2-N057, criterion 1): one row per project this
   * deployment serves, read independently, so one project's own read
   * failure never hides the rest. A missing GitHub App credential is
   * not one project's failure but the whole deployment's (every
   * project would fail it alike), so that answers the same error page
   * every other route gives it, not N identical rows. */
  app.get("/view", async (c) => {
    const list = projectList(c.req.routePath);
    if (!list.ok) {
      return simplePage(
        c,
        "The view is not configured",
        `Server misconfigured: the deployment's project list is misconfigured: ${list.missing.join("; ")}.`,
        500,
      );
    }
    const rows: ProjectRow[] = [];
    for (const project of list.projects) {
      try {
        const source = projectReader(project.owner, project.repo);
        const read = await liveOrKeptRead(
          project.owner,
          project.repo,
          source,
          undefined,
          { includeChecks: false, includeSettings: false },
        );
        const { state } = stateAtPage(read.page.files.get(STATE_PATH)!);
        rows.push({ project, state, sha: read.page.sha, error: null });
      } catch (err) {
        if (err instanceof GithubAppNotConfiguredError) {
          return errorPage(c, err, undefined, project, now, "/view");
        }
        rows.push({
          project,
          state: null,
          sha: null,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    return htmlResponse(c, renderIndexPage(rows), 200);
  });

  // The old, single-project node and task paths (P2-N054) redirect to
  // the first project's (P2-N057, criterion 3), so a bookmark keeps
  // working; every query parameter carries over unchanged. Registered
  // before the project tree route below, which would otherwise match
  // "node" and "task" as an `owner` (Hono matches overlapping routes
  // in registration order, not by specificity).
  app.get("/view/node/:id", (c) => {
    const first = firstProject(c.req.routePath);
    if (!first.ok) {
      return simplePage(c, "The view is not configured", first.message, 500);
    }
    const target =
      nodePagePath(first.project.owner, first.project.repo, c.req.param("id")) +
      new URL(c.req.url).search;
    return c.redirect(target, 302);
  });

  app.get("/view/task/:id", (c) => {
    const first = firstProject(c.req.routePath);
    if (!first.ok) {
      return simplePage(c, "The view is not configured", first.message, 500);
    }
    const target =
      taskPagePath(first.project.owner, first.project.repo, c.req.param("id")) +
      new URL(c.req.url).search;
    return c.redirect(target, 302);
  });

  app.get("/view/:owner/:repo", async (c) => {
    const owner = c.req.param("owner");
    const repo = c.req.param("repo");
    const resolved = resolveProject(owner, repo, c.req.routePath);
    if (!resolved.ok) {
      return simplePage(
        c,
        resolved.status === 500 ? "The view is not configured" : "Not found",
        resolved.message,
        resolved.status,
      );
    }
    const requestedRef = c.req.query("ref") || undefined;
    const selfPath = projectPath(owner, repo);
    const read = await statePage(
      c,
      owner,
      repo,
      requestedRef,
      selfPath,
      resolved.projects,
    );
    if (!read.ok) return read.response;
    const state = stateAtPage(read.page.files.get(STATE_PATH)!);
    const mode = openMode(c.req.query("open") || undefined);
    // One journal read for the failed-watches banner, the landing
    // page's own 24-hour error count (node P2-N266, specification
    // §5) and the open deployment waits: `null` when the journal
    // could not be read, so the error count shows nothing rather than
    // a wrong zero.
    const journalText = await readJournalTextOf(
      owner,
      repo,
      read.source,
      read.page,
      requestedRef === undefined,
    );
    const failedWatches = failedWatchesFrom(journalText, state.state);
    const errorCount24h =
      journalText === null
        ? null
        : countWithinWindow(
            parseServiceErrorLines(journalText),
            Date.parse(read.commit.fetchedAt),
            24 * 3600_000,
          );
    const deploymentWaits =
      journalText === null ? [] : openWaitsFromJournal(journalText);
    return htmlResponse(
      c,
      renderTreePage(
        state,
        read.commit,
        resolved.projects,
        mode,
        committedQuery(c),
        failedWatches,
        errorCount24h,
        deploymentWaits,
      ),
      200,
    );
  });

  app.get("/view/:owner/:repo/node/:id", async (c) => {
    const owner = c.req.param("owner");
    const repo = c.req.param("repo");
    const resolved = resolveProject(owner, repo, c.req.routePath);
    if (!resolved.ok) {
      return simplePage(
        c,
        resolved.status === 500 ? "The view is not configured" : "Not found",
        resolved.message,
        resolved.status,
      );
    }
    const requestedRef = c.req.query("ref") || undefined;
    const id = c.req.param("id");
    const selfPath = nodePagePath(owner, repo, id);
    const read = await statePage(
      c,
      owner,
      repo,
      requestedRef,
      selfPath,
      resolved.projects,
    );
    if (!read.ok) return read.response;
    const { state } = stateAtPage(read.page.files.get(STATE_PATH)!);
    const node = state?.nodes.find((n) => n.id === id);
    if (state === null || node === undefined) {
      return notFoundPage(
        c,
        read.commit,
        selfPath,
        state === null
          ? `${STATE_PATH} at ${read.page.sha} does not validate; the plan tree lists the problems.`
          : `No node ${id} in ${STATE_PATH} at ${read.page.sha}.`,
        resolved.projects,
      );
    }
    const journalText = await readJournalTextOf(
      owner,
      repo,
      read.source,
      read.page,
      requestedRef === undefined,
    );
    const failedWatches = failedWatchesForNode(
      failedWatchesFrom(journalText, state),
      id,
    );
    const liveWatches = liveWatchesOf(journalText, id);
    const setting = read.fromReading
      ? mergeRuleSettingFromText(read.settingsText)
      : await bestEffortMergeRuleSetting(owner, repo, read.page.sha);
    const taskLivenessSettings = read.fromReading
      ? taskLivenessSettingsFromText(read.settingsText)
      : await bestEffortTaskLivenessSettings(read.source, read.page.sha);
    return htmlResponse(
      c,
      renderNodePage(
        state,
        node,
        read.commit,
        resolved.projects,
        committedQuery(c),
        failedWatches,
        liveWatches,
        setting,
        journalText,
        taskLivenessSettings,
      ),
      200,
    );
  });

  // The node panel (X1): under the full `/<surface>/<owner>/<repo>/...`
  // scheme (D225). `resolveProject` is the same membership check the
  // page routes above run (P2-N057).
  app.get("/view/:owner/:repo/api/node/:id", async (c) => {
    const owner = c.req.param("owner");
    const repo = c.req.param("repo");
    const resolved = resolveProject(owner, repo, c.req.routePath);
    if (!resolved.ok) {
      return htmlResponse(
        c,
        resolved.status === 500
          ? renderNodePanelError(resolved.message)
          : renderNodePanelNotFound(resolved.message),
        resolved.status,
      );
    }
    const id = c.req.param("id");
    let source: CommitReader;
    try {
      source = projectReader(owner, repo);
    } catch (err) {
      return htmlResponse(
        c,
        renderNodePanelError(err instanceof Error ? err.message : String(err)),
        500,
      );
    }
    const requestedRef = c.req.query("ref") || undefined;
    const live = requestedRef === undefined;
    let read: LiveOrKeptRead;
    try {
      read = await liveOrKeptRead(owner, repo, source, requestedRef, {
        includeChecks: false,
        includeSettings: false,
      });
    } catch (err) {
      return htmlResponse(
        c,
        renderNodePanelError(err instanceof Error ? err.message : String(err)),
        502,
      );
    }
    const page = read.page;
    const commit = pageCommit(source, requestedRef, page);
    const { state } = stateAtPage(page.files.get(STATE_PATH)!);
    const node = state?.nodes.find((n) => n.id === id);
    if (state === null || node === undefined) {
      return htmlResponse(
        c,
        renderNodePanelNotFound(
          state === null
            ? `${STATE_PATH} at ${page.sha} does not validate; the plan tree lists the problems.`
            : `No node ${id} in ${STATE_PATH} at ${page.sha}.`,
        ),
        404,
      );
    }
    const pullRequests = await pullRequestPanelInfoCached(
      owner,
      repo,
      state,
      node.id,
      live,
      page,
    );
    const keptSettingsText = panelSettingsFromReading(
      owner,
      repo,
      live,
      page.sha,
    );
    const { setting, taskLivenessSettings } =
      keptSettingsText !== undefined
        ? {
            setting: mergeRuleSettingFromText(keptSettingsText),
            taskLivenessSettings:
              taskLivenessSettingsFromText(keptSettingsText),
          }
        : await panelSettingsLive(
            owner,
            repo,
            source,
            page.sha,
            page.resolvedRef,
            live,
          );
    // The journal is read only for "the task that asked" (item 2), the
    // attention form's gate on a `run-started` line (P6-N011, criterion
    // 4), an open task's quiet badge (P2-N211, criterion 3), or a
    // currently offered step's own firing, the node's or its check
    // child's (node P5-N100, criterion 3): skipped, with no extra
    // round trip, when none of those apply. A standing deployment
    // wait's own line on this node's panel (P5-N096 child B, criterion
    // 2) rides on the same read: best-effort where none of the above
    // already pays for it, since adding a read for that alone would
    // cost every `done` node a round trip most never need. The node's
    // own full page (below) and the owner's queue (../treePage.ts)
    // always carry the line regardless, reading the journal
    // unconditionally.
    const hasOpenDecisions = state.decisions.some(
      (d) => d.node === node.id && d.chosen === null,
    );
    const hasOpenTask = state.tasks.some(
      (t) => t.node === node.id && t.status === "open",
    );
    const byId = nodesById(state);
    const openTasks = openTaskByNode(state);
    const children = childrenOf(state);
    const ownOffer = offerOn(node, state, byId, children, openTasks).offered;
    const check = checkChildOf(node, byId);
    const checkOffer = check
      ? offerOn(check, state, byId, children, openTasks).offered
      : false;
    const journalText =
      hasOpenDecisions ||
      node.budget !== undefined ||
      hasOpenTask ||
      ownOffer ||
      checkOffer
        ? await readJournalTextOf(owner, repo, source, page, live)
        : null;
    return htmlResponse(
      c,
      renderNodePanel(
        state,
        node,
        commit,
        pullRequests,
        journalText,
        showcaseLinkFor(owner, repo),
        setting,
        taskLivenessSettings,
      ),
      200,
    );
  });

  // The nodes changed since a SHA (X2): the script's own comparison
  // against the SHA it kept in `localStorage` for the commit the
  // owner last had open (D224). Answers JSON, under the same `/api/`
  // scheme and the same 401-not-303 rule as the node panel above.
  app.get(
    "/view/:owner/:repo/api/changed-since/:sha",
    async (c): Promise<Response> => {
      const owner = c.req.param("owner");
      const repo = c.req.param("repo");
      const resolved = resolveProject(owner, repo, c.req.routePath);
      if (!resolved.ok) {
        return c.json({ error: resolved.message }, resolved.status);
      }
      const sha = c.req.param("sha");
      let source: CommitReader;
      try {
        source = projectReader(owner, repo);
      } catch (err) {
        return c.json(
          { error: err instanceof Error ? err.message : String(err) },
          500,
        );
      }
      if (!SHA.test(sha)) {
        return c.json({ error: "not a full commit SHA" }, 400);
      }
      let oldText: string;
      try {
        const cached = cache.get(sha, STATE_PATH);
        oldText = cached ?? (await source.readFileAtSha(sha, STATE_PATH));
        if (cached === undefined) cache.set(sha, STATE_PATH, oldText);
      } catch (err) {
        // The remembered SHA may be too old for GitHub to still answer,
        // or simply wrong: there is nothing to compare against, so
        // nothing is marked changed, the same as a first visit.
        return c.json(
          { error: err instanceof Error ? err.message : String(err) },
          404,
        );
      }
      let read: LiveOrKeptRead;
      try {
        read = await liveOrKeptRead(owner, repo, source, undefined, {
          includeChecks: false,
          includeSettings: false,
        });
      } catch (err) {
        return c.json(
          { error: err instanceof Error ? err.message : String(err) },
          502,
        );
      }
      const page = read.page;
      const { state: oldState } = stateAtPage(oldText);
      const { state: newState } = stateAtPage(page.files.get(STATE_PATH)!);
      if (oldState === null || newState === null) {
        return c.json({ changed: [], sha: page.sha });
      }
      return c.json({
        changed: changedNodesSince(oldState, newState),
        sha: page.sha,
      });
    },
  );

  // The tree served as data (X3): the skeleton, for the script to
  // patch rows against on a background update instead of re-fetching
  // the whole page. Same ownership check, `/api/` 401 rule and `ref`
  // handling as the node panel and changed-since above.
  app.get("/view/:owner/:repo/api/tree", async (c): Promise<Response> => {
    const owner = c.req.param("owner");
    const repo = c.req.param("repo");
    const resolved = resolveProject(owner, repo, c.req.routePath);
    if (!resolved.ok) {
      return c.json({ error: resolved.message }, resolved.status);
    }
    let source: CommitReader;
    try {
      source = projectReader(owner, repo);
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : String(err) },
        500,
      );
    }
    const requestedRef = c.req.query("ref") || undefined;
    let read: LiveOrKeptRead;
    try {
      read = await liveOrKeptRead(owner, repo, source, requestedRef, {
        includeChecks: false,
        includeSettings: false,
      });
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : String(err) },
        502,
      );
    }
    const page = read.page;
    const { state } = stateAtPage(page.files.get(STATE_PATH)!);
    if (state === null) {
      return c.json({ sha: page.sha, fetchedAt: page.fetchedAt, nodes: [] });
    }
    // Read through the same cache the page load already filled at
    // this commit (P5-N096 child B), and, below the threshold, the
    // same kept reading (node P2-N294): a background poll at an
    // unchanged SHA costs no new read, so the live patch (node P5-N037)
    // keeps the needs-you mark and count in step with a standing wait.
    const journalText = await readJournalTextOf(
      owner,
      repo,
      source,
      page,
      requestedRef === undefined,
    );
    const waitingNodeIds = waitingNodeIdsFrom(journalText);
    return c.json(
      buildSkeleton(
        state,
        page.sha,
        page.fetchedAt,
        now().getTime(),
        waitingNodeIds,
      ),
    );
  });

  /** One string field of a posted form, trimmed; empty when absent. */
  function formField(form: Record<string, unknown>, name: string): string {
    const value = form[name];
    return typeof value === "string" ? value.trim() : "";
  }

  async function postedForm(c: Context): Promise<Record<string, unknown>> {
    try {
      return await c.req.parseBody();
    } catch {
      return {};
    }
  }

  /** The page a write failed from: the error named, nothing committed. */
  function writeFailed(c: Context, err: unknown, back: string): Response {
    if (err instanceof WriteRefusedError) {
      const committed =
        err.merged.length > 0
          ? `Nothing from this write was committed, though ${err.merged.join(", ")} ${err.merged.length === 1 ? "was" : "were"} merged before the refusal.`
          : "Nothing was committed.";
      return simplePage(
        c,
        "Refused: the change would violate the state's invariants",
        `${committed}\n${err.findings.map((f) => `violation ${f.invariant}${f.subject ? ` ${f.subject}` : ""}: ${f.message}`).join("\n")}`,
        422,
        back,
      );
    }
    if (err instanceof NotFoundError) {
      return simplePage(
        c,
        "Not found",
        `${err.message}. Nothing was committed.`,
        404,
        back,
      );
    }
    if (err instanceof NotMergeableError) {
      return simplePage(
        c,
        "A pull request cannot be merged",
        `${err.message}. ${mergeRefusalRawText(err)} A node is done only when its pull requests are merged. Nothing was committed.`,
        409,
        back,
      );
    }
    if (err instanceof WriteAttemptsExhaustedError) {
      return simplePage(c, "The branch kept moving", err.message, 409, back);
    }
    if (err instanceof GitConflictError) {
      return simplePage(
        c,
        "The branch moved",
        `${err.message}; try again.`,
        409,
        back,
      );
    }
    if (err instanceof StateUnreadableError) {
      return simplePage(
        c,
        "The state file does not validate",
        `${err.message}; fix the file by hand before the view can write. Nothing was committed.`,
        409,
        back,
      );
    }
    if (err instanceof GithubAppNotConfiguredError) {
      return simplePage(
        c,
        "The service is not configured",
        err.message,
        500,
        back,
      );
    }
    if (
      err instanceof PullRequestError ||
      err instanceof GithubAppAuthError ||
      err instanceof GithubFetchError ||
      err instanceof GitWriteError
    ) {
      return simplePage(
        c,
        "GitHub refused the write",
        `${err.message} (HTTP ${err.status}): ${err.body}. Nothing was committed.`,
        502,
        back,
      );
    }
    return simplePage(
      c,
      "The write failed",
      `${err instanceof Error ? err.message : String(err)}. Nothing was committed.`,
      500,
      back,
    );
  }

  /**
   * The write routes' successful answer (X4 of the specification of
   * P5-N003): the changed node's panel and full-page fragment, and the
   * tree's counts, for the script to patch in place — whichever of
   * them the page the form was posted from carries — with no second
   * request for a whole page (D223: the script always runs it).
   * `state` is the state the write just committed, read from the
   * `mutate` callback's own argument, which `StateStore.write` mutates
   * and reorders in place, so this needs no extra read of its own.
   */
  async function writeAnswer(
    c: Context,
    source: CommitReader,
    result: WriteResult,
    state: State,
    nodeId: string | null,
    decisionClosed: string | null,
    setting?: MergeRule,
  ): Promise<Response> {
    const fetchedAt = now().toISOString();
    const commit: PageCommit = {
      owner: source.owner,
      repo: source.repo,
      requestedRef: undefined,
      resolvedRef: result.branch,
      sha: result.sha,
      fetchedAt,
      githubRateLimit: describeLastSeenGithubRateLimit(),
    };
    const node =
      nodeId === null ? undefined : state.nodes.find((n) => n.id === nodeId);
    const pullRequests = node
      ? await pullRequestPanelInfo(source.owner, source.repo, state, node.id)
      : undefined;
    // Same skip as the panel's own GET route above: the journal is
    // read only when the changed node still carries an open decision
    // to show "the task that asked" for, a budget the attention form's
    // gate needs (P6-N011, criterion 4), an open task to show a quiet
    // badge for (P2-N211, criterion 3), or a currently offered step's
    // own firing, the node's or its check child's (node P5-N100,
    // criterion 3). The `tree` fragment below is patched from whatever
    // this read answers: a wait-matched node outside this one's own
    // reasons can go momentarily unmarked in the DOM until the next
    // background poll of `/api/tree` (which always reads the journal)
    // corrects it — a bounded staleness preferred over paying a round
    // trip on every write for a deployment wait most writes have
    // nothing to do with (P5-N096 child B).
    const hasOpenDecisions =
      node !== undefined &&
      state.decisions.some((d) => d.node === node.id && d.chosen === null);
    const hasOpenTask =
      node !== undefined &&
      state.tasks.some((t) => t.node === node.id && t.status === "open");
    const offersFiring = (): boolean => {
      if (node === undefined) return false;
      const byId = nodesById(state);
      const children = childrenOf(state);
      const openTasks = openTaskByNode(state);
      if (offerOn(node, state, byId, children, openTasks).offered) return true;
      const check = checkChildOf(node, byId);
      return check
        ? offerOn(check, state, byId, children, openTasks).offered
        : false;
    };
    const journalText =
      node !== undefined &&
      (hasOpenDecisions ||
        node.budget !== undefined ||
        hasOpenTask ||
        offersFiring())
        ? await (async () => {
            try {
              return await projectStoreFn(
                source.owner,
                source.repo,
              ).readJournalAt(result.sha);
            } catch {
              return null;
            }
          })()
        : null;
    const waitingNodeIds = waitingNodeIdsFrom(journalText);
    // No taskLivenessSettings read here, unlike the two GET routes
    // above (specification §9: "routes.ts already reads the
    // settings"): this answer's own commit is new, so reading it
    // again would be a fresh GitHub call, not the free, same-SHA
    // reuse those two get (P5-N002, criteria 11 and 12, the round
    // trips this write answer must not grow). The deadline row
    // appears on the node's next full load.
    return c.json({
      sha: result.sha,
      node: node ? node.id : null,
      decisionClosed,
      panel: node
        ? renderNodePanel(
            state,
            node,
            commit,
            pullRequests,
            journalText,
            showcaseLinkFor(source.owner, source.repo),
            setting,
          )
        : null,
      main: node
        ? renderNodeMain(
            state,
            node,
            commit,
            result.sha,
            [],
            setting,
            journalText,
            journalText != null
              ? failedWatchesForNode(
                  openFailedWatches(journalText, state.decisions),
                  node.id,
                )
              : [],
          )
        : null,
      tree: buildSkeleton(
        state,
        result.sha,
        fetchedAt,
        now().getTime(),
        waitingNodeIds,
      ),
    });
  }

  app.post("/view/:owner/:repo/decision/:id/close", async (c) => {
    const owner = c.req.param("owner");
    const repo = c.req.param("repo");
    const resolved = resolveProject(owner, repo, c.req.routePath);
    if (!resolved.ok) {
      return simplePage(
        c,
        resolved.status === 500 ? "The view is not configured" : "Not found",
        resolved.message,
        resolved.status,
      );
    }
    const id = c.req.param("id");
    const form = await postedForm(c);
    const picked = formField(form, "chosen");
    const chosen = picked === OTHER_ANSWER ? formField(form, "other") : picked;
    const note = formField(form, "note");
    const standing = formField(form, "standing") === "yes";
    const back = projectPath(owner, repo);
    if (chosen === "") {
      return simplePage(
        c,
        "No answer given",
        "Choose an option or write another answer. Nothing was committed.",
        400,
        back,
      );
    }
    let node: string | null = null;
    let written: State | null = null;
    try {
      const source = projectReader(owner, repo);
      const result = await projectStoreFn(owner, repo, c).write(
        `${id}: ${chosen}`,
        (state) => {
          const applied = closeDecision(
            state,
            {
              decisionId: id,
              chosen,
              ...(note ? { rationale: note } : {}),
              standing,
              session: VIEW_SESSION,
              answeredBy: "view",
              kind: "decision-close",
            },
            now().toISOString().slice(0, 10),
          );
          node = applied.decision.node;
          written = state;
          return applied.event;
        },
      );
      await checkFire(owner, repo);
      return writeAnswer(c, source, result, written!, node, id);
    } catch (err) {
      return writeFailed(c, err, back);
    }
  });

  // "Discuss with the assistant" (node P5-N051): never a write of
  // orchestration/state.json — the call is recorded in the journal
  // alone, through `discussDecision`, which never closes, changes or
  // gates the decision. Answers `discuss` always, whether or not it
  // actually posted, so the script can show the owner why not; every
  // other field `writeAnswer` would carry is simply absent, and
  // `applyWriteAnswer` (../view/appScript.ts) no-ops on each of them.
  app.post("/view/:owner/:repo/decision/:id/discuss", async (c) => {
    const owner = c.req.param("owner");
    const repo = c.req.param("repo");
    const resolved = resolveProject(owner, repo, c.req.routePath);
    if (!resolved.ok) {
      return c.json({ error: resolved.message }, resolved.status);
    }
    const id = c.req.param("id");
    const store = projectStoreFn(owner, repo);
    try {
      const read = await store.read();
      if (read.state === null) {
        return c.json({
          discuss: {
            posted: false,
            message: `${STATE_PATH} at ${read.sha} does not validate.`,
          },
        });
      }
      const decision = read.state.decisions.find((d) => d.id === id);
      if (!decision) {
        return c.json({
          discuss: { posted: false, message: `No decision ${id}.` },
        });
      }
      if (decision.chosen !== null) {
        return c.json({
          discuss: { posted: false, message: `${id} is already closed.` },
        });
      }
      const journalText = await store.readJournalAt(read.sha);
      const mailbox = latestRegisteredMailbox(
        parseWatchJournal(journalText).mailboxRegistered,
      );
      const result = await discussDecision(
        store,
        mailboxCommentsFn,
        id,
        mailbox,
        journalText,
        now(),
      );
      return c.json({ discuss: result });
    } catch (err) {
      return c.json({
        discuss: {
          posted: false,
          message: err instanceof Error ? err.message : String(err),
        },
      });
    }
  });

  app.post("/view/:owner/:repo/node/:id/action", async (c) => {
    const owner = c.req.param("owner");
    const repo = c.req.param("repo");
    const resolved = resolveProject(owner, repo, c.req.routePath);
    if (!resolved.ok) {
      return simplePage(
        c,
        resolved.status === 500 ? "The view is not configured" : "Not found",
        resolved.message,
        resolved.status,
      );
    }
    const id = c.req.param("id");
    const back = nodePagePath(owner, repo, id);
    const form = await postedForm(c);
    const action = formField(form, "action");
    if (!(NODE_ACTIONS as readonly string[]).includes(action)) {
      return simplePage(
        c,
        "No such action",
        `${JSON.stringify(action)} is not an action this view offers. Nothing was committed.`,
        400,
        back,
      );
    }
    const input = nodeActionInput(
      id,
      action as NodeAction,
      formField(form, "note"),
      VIEW_SESSION,
    );
    const store = projectStoreFn(owner, repo, c);
    const pullRequests = (): PullRequests => projectPullRequestsFn(owner, repo);
    try {
      // A failed verification is not the owner's to lift: the hold on
      // the check node is what offers the rework, and a posted lift
      // would withdraw it. The page does not offer it; this refuses it.
      const head = await store.read();
      const there = head.state?.nodes.find((n) => n.id === id);
      if (
        action === "lift-hold" &&
        there?.kind === "check" &&
        there.hold?.kind === "blocked"
      ) {
        return simplePage(
          c,
          "A failed verification is not lifted",
          `${id} is a verification that failed. The rework is offered on the node it verifies and starts without you; to overrule the verification, accept the review on that node. Nothing was committed.`,
          409,
          back,
        );
      }
      // Read only where `updateNode`'s own guards need it (P6-N008,
      // criteria 2, 6) — an accept on a verifying node, or a lift of a
      // check node already held gated — and then unswallowed, as
      // `node_update`'s own tool resolves it (src/stateTools.ts): a
      // setting-only node's gated hold must not read as un-deferred
      // for want of the project's own setting, which is criterion 2
      // and 6's finding. Every other action needs no extra round trip.
      const needsMergeRuleSetting =
        (action === "accept-review" && there?.stage === "verifying") ||
        (action === "lift-hold" &&
          there?.kind === "check" &&
          there.hold?.kind === "gated");
      const mergeRuleSetting = needsMergeRuleSetting
        ? parseMergeRuleSetting(await store.readSettingsAt(head.sha))
        : undefined;
      const wasOwnerApproves =
        action === "accept-review" &&
        there?.stage === "verifying" &&
        effectiveMergeRule(there, mergeRuleSetting) === "owner-approves";
      // Done needs the node's pull requests merged: the service merges
      // them as `write`'s step, run only after the close has trialled
      // clean against the invariants, and only once even if the
      // branch moves and the write retries (P4-N073).
      let merged: string[] = [];
      let mergeCommits: Array<{ ref: string; sha: string }> = [];
      const step =
        input.stage === "done"
          ? async (state: State): Promise<void> => {
              await requirePendingDocs(store, pullRequests, state, id);
              const ensured = await ensureMerged(
                pullRequests,
                mergeSetOf(state, id),
                undefined,
                expectedHeads(state, id),
                supersededPullRequestsOf(state, id),
              );
              merged = ensured.merged;
              mergeCommits = ensured.mergeCommits;
            }
          : undefined;
      let result: WriteResult;
      let written: State | null = null;
      try {
        result = await store.write(
          `${id}: ${input.reason}`,
          (state) => {
            written = state;
            return updateNode(
              state,
              input,
              now().toISOString().slice(0, 10),
              now()
                .toISOString()
                .replace(/\.\d{3}Z$/, "Z"),
              mergeRuleSetting,
            ).event;
          },
          step,
        );
      } catch (err) {
        if (err instanceof WriteRefusedError && merged.length > 0) {
          throw new WriteRefusedError(err.findings, merged);
        }
        if (err instanceof NotMergeableError) {
          await appendMergeRefusalLine(
            store,
            err,
            { node: id, task: null, session: VIEW_SESSION },
            now(),
          );
        }
        throw err;
      }
      if (mergeCommits.length > 0) {
        await appendMergeWatchLines(
          store,
          mergeCommits,
          id,
          null,
          VIEW_SESSION,
          now(),
        );
        const mergedNode = written!.nodes.find((n: Node) => n.id === id);
        if (mergedNode !== undefined) {
          try {
            const settings = parseToolsSettings(
              await store.readOrchestratorSettingsAt(await store.headSha()),
            );
            const workflows = effectiveTools(
              mergedNode,
              "afterMerge",
              settings,
            );
            if (workflows.length > 0) {
              const nodeRepository = repositoryOf(mergedNode, written!);
              const resolvedFence = mergedNode.fence
                ? resolveFence(written!, mergedNode.fence)
                : null;
              const [toolOwner, toolRepo] = nodeRepository.split("/") as [
                string,
                string,
              ];
              const runtime = fireRuntimeFn(toolOwner, toolRepo);
              await dispatchAfterMergeTools(
                {
                  getToolRun: runtime?.getToolRun ?? getDefaultToolRun,
                  defaultBranch: (repo2) => pullRequests().defaultBranch(repo2),
                  readJournal: async () =>
                    store.readJournalAt(await store.headSha()),
                  appendJournalLine: (message, buildLine) =>
                    store.appendJournalLine(message, buildLine),
                  now,
                },
                mergeCommits,
                {
                  id: mergedNode.id,
                  title: mergedNode.title,
                  stage: mergedNode.stage,
                },
                workflows,
                null,
                {
                  project: `${owner}/${repo}`,
                  repository: nodeRepository,
                  fence: resolvedFence
                    ? {
                        name: mergedNode.fence!,
                        include: resolvedFence.include,
                        exclude: resolvedFence.exclude,
                      }
                    : null,
                  acceptanceCheck: mergedNode.acceptanceCheck
                    ? { paths: mergedNode.acceptanceCheck.paths }
                    : null,
                },
              );
            }
          } catch (err) {
            await recordServiceError(
              (message, buildLine) =>
                store.appendJournalLine(message, buildLine),
              "after-merge-tool-dispatch",
              err,
              { node: mergedNode.id },
            );
          }
        }
      }
      if (wasOwnerApproves) {
        await appendMergeRuleFinishedLine(
          store,
          id,
          "owner-approves",
          "accept",
          now(),
        );
      }
      await checkFire(owner, repo);
      return writeAnswer(
        c,
        projectReader(owner, repo),
        result,
        written!,
        id,
        null,
        mergeRuleSetting,
      );
    } catch (err) {
      return writeFailed(c, err, back);
    }
  });

  // The owner's one-click rating of a node's delivered value
  // (P5-N121, criteria 2, 5, 6): a `node_update` of its own, as the
  // node action route is, but for a field only the owner may write
  // and that sets no `WriteEventKind` — a rating is not one of the
  // four kinds the node action route's own writes are, the same
  // reason `handleNotice` below sets none.
  app.post("/view/:owner/:repo/node/:id/value", async (c) => {
    const owner = c.req.param("owner");
    const repo = c.req.param("repo");
    const resolved = resolveProject(owner, repo, c.req.routePath);
    if (!resolved.ok) {
      return simplePage(
        c,
        resolved.status === 500 ? "The view is not configured" : "Not found",
        resolved.message,
        resolved.status,
      );
    }
    const id = c.req.param("id");
    const back = nodePagePath(owner, repo, id);
    const form = await postedForm(c);
    const level = Number(formField(form, "level"));
    const problem = levelProblem(level);
    if (problem !== null) {
      return simplePage(
        c,
        "Not a valid level",
        `${problem}. Nothing was committed.`,
        400,
        back,
      );
    }
    const store = projectStoreFn(owner, repo, c);
    try {
      let written: State | null = null;
      const result = await store.write(
        `${id}: rate delivered value ${level}`,
        (state) => {
          written = state;
          return updateNode(
            state,
            {
              nodeId: id,
              reason: "Rate delivered value",
              value: { level, basis: "estimate" },
              session: VIEW_SESSION,
            },
            now().toISOString().slice(0, 10),
            now()
              .toISOString()
              .replace(/\.\d{3}Z$/, "Z"),
          ).event;
        },
      );
      return writeAnswer(
        c,
        projectReader(owner, repo),
        result,
        written!,
        id,
        null,
      );
    } catch (err) {
      return writeFailed(c, err, back);
    }
  });

  // "Note friction here" (P5-N111, criterion 3; P5-N112, "every
  // control writes through `improvement_add` with no second code
  // path"): one notice control, writing one improvement entry with
  // `source: "owner"` — never a write of a node, task or decision, so
  // it needs none of the lifecycle guards above. The answer is shown
  // as an operation's is (P5-N087): JSON for the script, a plain page
  // naming the result otherwise. Every route below — the node's own
  // (P5-N111), the decision panel's, a task's and every other page's
  // (P5-N112) — calls this one function; none writes `improvements`
  // any other way.
  async function handleNotice(
    c: Context,
    owner: string,
    repo: string,
    back: string,
    place: ImprovementPlace,
    exists: (state: State) => boolean,
    missingMessage: string,
    notedMessage: string,
    commitMessage: string,
  ): Promise<Response> {
    const form = await postedForm(c);
    const text = formField(form, "text");
    if (text.length === 0 || text.length > IMPROVEMENT_TEXT_MAX_CHARS) {
      return operationAnswer(
        c,
        false,
        text.length === 0
          ? "A notice needs text. Nothing was committed."
          : `A notice is at most ${IMPROVEMENT_TEXT_MAX_CHARS} characters. Nothing was committed.`,
        400,
        back,
      );
    }
    const store = projectStoreFn(owner, repo, c);
    try {
      const head = await store.read();
      if (!head.state || !exists(head.state)) {
        return operationAnswer(c, false, missingMessage, 400, back);
      }
      await store.write(
        commitMessage,
        (state) =>
          addImprovementEntry(
            state,
            { place, text, source: "owner", session: VIEW_SESSION },
            now()
              .toISOString()
              .replace(/\.\d{3}Z$/, "Z"),
          ).event,
      );
      return operationAnswer(c, true, notedMessage, 200, back);
    } catch (err) {
      return operationAnswer(
        c,
        false,
        err instanceof Error ? err.message : String(err),
        400,
        back,
      );
    }
  }

  app.post("/view/:owner/:repo/node/:id/notice", async (c) => {
    const owner = c.req.param("owner");
    const repo = c.req.param("repo");
    const resolved = resolveProject(owner, repo, c.req.routePath);
    if (!resolved.ok) {
      return c.json({ error: resolved.message }, resolved.status);
    }
    const id = c.req.param("id");
    return handleNotice(
      c,
      owner,
      repo,
      nodePagePath(owner, repo, id),
      { node: id },
      (state) => state.nodes.some((n) => n.id === id),
      `No node ${id}. Nothing was committed.`,
      `Noted on ${id}.`,
      `${id}: notice`,
    );
  });

  // The decision panel's own notice control (P5-N112, criterion: the
  // rest of plan criterion 3), wherever a decision's full context is
  // shown — the node page, the node panel, and the project decisions
  // shown with no node. A decision already answered carries no form
  // at all (actions.ts's `decisionNoticeForm`), so the route is never
  // reached for one; this still checks the decision exists, same as
  // the node route does.
  app.post("/view/:owner/:repo/decision/:id/notice", async (c) => {
    const owner = c.req.param("owner");
    const repo = c.req.param("repo");
    const resolved = resolveProject(owner, repo, c.req.routePath);
    if (!resolved.ok) {
      return c.json({ error: resolved.message }, resolved.status);
    }
    const id = c.req.param("id");
    return handleNotice(
      c,
      owner,
      repo,
      projectPath(owner, repo),
      { decision: id },
      (state) => state.decisions.some((d) => d.id === id),
      `No decision ${id}. Nothing was committed.`,
      `Noted on ${id}.`,
      `${id}: notice`,
    );
  });

  // A task's own notice control (P5-N112).
  app.post("/view/:owner/:repo/task/:id/notice", async (c) => {
    const owner = c.req.param("owner");
    const repo = c.req.param("repo");
    const resolved = resolveProject(owner, repo, c.req.routePath);
    if (!resolved.ok) {
      return c.json({ error: resolved.message }, resolved.status);
    }
    const id = c.req.param("id");
    return handleNotice(
      c,
      owner,
      repo,
      taskPagePath(owner, repo, id),
      { task: id },
      (state) => state.tasks.some((t) => t.id === id),
      `No task ${id}. Nothing was committed.`,
      `Noted on ${id}.`,
      `${id}: notice`,
    );
  });

  // Every page that names no single node, decision or task of its
  // own still carries a notice control, its place the page itself
  // (P5-N112): the plan tree, and the improvement list below.
  app.post("/view/:owner/:repo/notice", async (c) => {
    const owner = c.req.param("owner");
    const repo = c.req.param("repo");
    const resolved = resolveProject(owner, repo, c.req.routePath);
    if (!resolved.ok) {
      return c.json({ error: resolved.message }, resolved.status);
    }
    const pagePath = projectPath(owner, repo);
    return handleNotice(
      c,
      owner,
      repo,
      pagePath,
      { page: pagePath },
      () => true,
      "",
      "Noted on the plan tree.",
      "notice",
    );
  });

  app.post("/view/:owner/:repo/improvements/notice", async (c) => {
    const owner = c.req.param("owner");
    const repo = c.req.param("repo");
    const resolved = resolveProject(owner, repo, c.req.routePath);
    if (!resolved.ok) {
      return c.json({ error: resolved.message }, resolved.status);
    }
    const pagePath = improvementsPagePath(owner, repo);
    return handleNotice(
      c,
      owner,
      repo,
      pagePath,
      { page: pagePath },
      () => true,
      "",
      "Noted on the improvement list.",
      "notice",
    );
  });

  // The operations allowlist (node P2-N234; the specification of
  // p2-n223-aws-operations.md, criterion 10): one fixed name,
  // `rerun-failed-run`, naming the node it runs on and no free
  // command — refused, naming why, for a name outside the allowlist, a
  // project outside the deployment's list (resolveProject, the same
  // check every route above runs), a missing view cookie or a
  // cross-site post (both already refused by `cookieGuard` and
  // `methodGuard` above `acceptsPost`, V17). Writes one
  // `operation-started` journal event (criterion 12) through
  // `appendJournalLine`, exactly as "Discuss with the assistant" does
  // — never a write of `orchestration/state.json` — and never throws:
  // a refusal to start is named in the answer the script shows beside
  // the button.
  app.post("/view/:owner/:repo/node/:id/operation", async (c) => {
    const owner = c.req.param("owner");
    const repo = c.req.param("repo");
    const resolved = resolveProject(owner, repo, c.req.routePath);
    if (!resolved.ok) {
      return c.json({ error: resolved.message }, resolved.status);
    }
    const id = c.req.param("id");
    const back = nodePagePath(owner, repo, id);
    const form = await postedForm(c);
    const operation = formField(form, "operation");
    if (!isOperation(operation)) {
      return operationAnswer(
        c,
        false,
        `${JSON.stringify(operation)} is not an operation this view offers. Nothing was started.`,
        400,
        back,
      );
    }
    const runId = formField(form, "runId");
    if (!/^\d+$/.test(runId)) {
      return operationAnswer(
        c,
        false,
        "runId must be the run's own numeric identifier. Nothing was started.",
        400,
        back,
      );
    }
    // The run's own repository (node P2-N234 rework): a node's work
    // can be in another repository than the project whose page shows
    // it, so the button names it and this route reruns there, never on
    // the view's own owner/repo regardless. Missing (an old cached
    // page) falls back to the view's own project, as before.
    const repositoryField = formField(form, "repository");
    const target = repositoryField
      ? parseProjectId(repositoryField)
      : { owner, repo };
    if (!target) {
      return operationAnswer(
        c,
        false,
        `repository must be the run's own "<owner>/<repo>". Nothing was started.`,
        400,
        back,
      );
    }
    try {
      // rerun-failed-run is the allowlist's only member in this slice
      // (the specification's "The names, fixed once"): GitHub's
      // rerun-failed-jobs endpoint, through the App, with the
      // `Actions: Read and write` it already holds — no new App
      // permission, the function itself holding no AWS power at all
      // (D544).
      const { status } = await rerunFailedRunFn(
        target.owner,
        target.repo,
      ).rerun(target.owner, target.repo, runId);
      await projectStoreFn(owner, repo, c).appendJournalLine(
        `${id}: ${operation} started on run ${runId}`,
        () =>
          operationStartedLine({
            ts: now()
              .toISOString()
              .replace(/\.\d{3}Z$/, "Z"),
            operation,
            project: `${owner}/${repo}`,
            node: id,
            run: runId,
            session: VIEW_SESSION,
            status,
          }),
      );
      return operationAnswer(c, true, `Restarting run ${runId}.`, 200, back);
    } catch (err) {
      return operationAnswer(
        c,
        false,
        err instanceof Error ? err.message : String(err),
        200,
        back,
      );
    }
  });

  // The view's own "Fire again" button (node P5-N100, criteria 3 and
  // 4): the owner's explicit retry of one node and step that still
  // offers it, never `decideFires`' own candidate order or its
  // bare-attempt caps — `runFireAgain` (../fire/run.js) bypasses those
  // entirely, since an owner's press is never a bare attempt to count.
  // `target` differs from `:id` only for a check child's own `verify`
  // (the node panel's firing section, ./nodePanel.ts): `:id` is always
  // the panel node, which is where the browser is sent back to.
  app.post("/view/:owner/:repo/node/:id/fire-again", async (c) => {
    const owner = c.req.param("owner");
    const repo = c.req.param("repo");
    const resolved = resolveProject(owner, repo, c.req.routePath);
    if (!resolved.ok) {
      return simplePage(
        c,
        resolved.status === 500 ? "The view is not configured" : "Not found",
        resolved.message,
        resolved.status,
      );
    }
    const id = c.req.param("id");
    const back = nodePagePath(owner, repo, id);
    const form = await postedForm(c);
    const step = formField(form, "step");
    if (!(STEPS as readonly string[]).includes(step)) {
      return operationAnswer(
        c,
        false,
        `${JSON.stringify(step)} is not a step. Nothing was fired.`,
        400,
        back,
      );
    }
    const target = formField(form, "target") || id;
    const runtime = fireRuntimeFn(owner, repo);
    if (!runtime) {
      return operationAnswer(
        c,
        false,
        "Firing is not configured for this project. Nothing was fired.",
        400,
        back,
      );
    }
    const store = projectStoreFn(owner, repo, c);
    try {
      const result = await runFireAgain(store, runtime, target, step as Step, {
        session: VIEW_SESSION,
      });
      if (!result.ok) {
        return operationAnswer(
          c,
          false,
          `${result.reason}. Nothing was fired.`,
          400,
          back,
        );
      }
      const message =
        result.outcome === "fired-session"
          ? "Fired. A session started."
          : result.outcome === "fire-429"
            ? "Fired, but the endpoint answered rate-limited; it will be retried."
            : "Fired, but no session started.";
      return operationAnswer(c, true, message, 200, back);
    } catch (err) {
      return operationAnswer(
        c,
        false,
        err instanceof Error ? err.message : String(err),
        400,
        back,
      );
    }
  });

  /** The `measure` section at one commit (P6-N011, child A): the
   * defaults when the file is absent, unreadable or malformed, the
   * same way `isFenceRequired` and the fire/watch/triager settings
   * read their own sections. */
  const measureSettingsAt = async (owner: string, repo: string, sha: string) =>
    parseMeasureSettings(
      await readSettingsText(projectReader(owner, repo), sha),
    );

  // The live page's background focus post (P6-N011, "The time the
  // view was in focus"): `navigator.sendBeacon`, so the response body
  // is never read — refused or accepted, nothing here renders a page.
  app.post("/view/:owner/:repo/focus", async (c) => {
    const owner = c.req.param("owner");
    const repo = c.req.param("repo");
    const resolved = resolveProject(owner, repo, c.req.routePath);
    if (!resolved.ok) return c.body(null, resolved.status === 500 ? 500 : 404);
    const form = await postedForm(c);
    const seconds = Number(formField(form, "seconds"));
    const store = projectStoreFn(owner, repo);
    try {
      const head = await store.read();
      if (head.state === null) return c.body(null, 409);
      const settings = await measureSettingsAt(owner, repo, head.sha);
      if (!settings.focus.enabled) {
        return c.body(
          "refused: the focus tier is off (measure.focus.enabled is false). Nothing was recorded.",
          403,
        );
      }
      if (!Number.isFinite(seconds) || seconds <= 0) {
        return c.body(
          "refused: seconds must be a positive, finite figure. Nothing was recorded.",
          400,
        );
      }
      if (seconds > 2 * settings.focus.bucketMinutes * 60) {
        return c.body(
          "refused: more than twice the focus bucket in one post — a clock jump, not attention. Nothing was recorded.",
          400,
        );
      }
      const project = `${owner}/${repo}`;
      const journalText = await store.readJournalAt(head.sha);
      const { viewFocus } = parseRunJournal(journalText);
      const today = now().toISOString().slice(0, 10);
      const postsToday = viewFocus.filter(
        (l) => l.project === project && l.ts.slice(0, 10) === today,
      ).length;
      if (postsToday >= settings.focus.perDayCap) {
        return c.body(
          "refused: capped — the focus tier's daily post cap is already reached. Nothing was recorded.",
          429,
        );
      }
      const ts = now()
        .toISOString()
        .replace(/\.\d{3}Z$/, "Z");
      await store.appendJournalLine(`${project}: view focus`, () =>
        viewFocusLine({ ts, project, seconds }),
      );
      return c.body(null, 204);
    } catch (err) {
      return c.body(err instanceof Error ? err.message : String(err), 500);
    }
  });

  // The owner's own estimate of attention, in minutes, on a budgeted
  // node's current run (P6-N011, "The owner's own estimate in
  // minutes"): the last entry for a run wins, read back by `run_read`.
  app.post("/view/:owner/:repo/node/:id/attention", async (c) => {
    const owner = c.req.param("owner");
    const repo = c.req.param("repo");
    const resolved = resolveProject(owner, repo, c.req.routePath);
    if (!resolved.ok) {
      return simplePage(
        c,
        resolved.status === 500 ? "The view is not configured" : "Not found",
        resolved.message,
        resolved.status,
      );
    }
    const id = c.req.param("id");
    const back = nodePagePath(owner, repo, id);
    const form = await postedForm(c);
    const minutes = Number(formField(form, "minutes"));
    const store = projectStoreFn(owner, repo);
    try {
      const head = await store.read();
      if (head.state === null) {
        return simplePage(
          c,
          "Not found",
          `orchestration/state.json at ${head.sha} does not validate`,
          409,
          back,
        );
      }
      const node = head.state.nodes.find((n) => n.id === id);
      if (!node) {
        return simplePage(c, "Not found", `no node ${id}`, 404, back);
      }
      if (!Number.isInteger(minutes) || minutes <= 0) {
        return simplePage(
          c,
          "Not a valid figure",
          "Minutes must be a positive integer. Nothing was recorded.",
          400,
          back,
        );
      }
      const settings = await measureSettingsAt(owner, repo, head.sha);
      if (minutes > settings.attention.maxMinutes) {
        return simplePage(
          c,
          "Above the bound",
          `Minutes must be at most ${settings.attention.maxMinutes}. Nothing was recorded.`,
          400,
          back,
        );
      }
      const journalText = await store.readJournalAt(head.sha);
      const { runStarted } = parseRunJournal(journalText);
      const starts = runStarted.filter((r) => r.node === id);
      if (starts.length === 0) {
        return simplePage(
          c,
          "No run has started",
          `${id} has no run-started line yet; the form is offered once a run starts. Nothing was recorded.`,
          409,
          back,
        );
      }
      const number = Math.max(...starts.map((s) => s.number));
      const ts = now()
        .toISOString()
        .replace(/\.\d{3}Z$/, "Z");
      const result = await store.appendJournalLine(
        `${id}: attention ${minutes}m`,
        () => runAttentionLine({ ts, node: id, number, minutes }),
      );
      await checkFire(owner, repo);
      return writeAnswer(
        c,
        projectReader(owner, repo),
        result,
        head.state,
        id,
        null,
      );
    } catch (err) {
      return writeFailed(c, err, back);
    }
  });

  // The owner's mark that one of a node's pull requests was reverted
  // (P6-N011, "The counts"): nothing in the service reverts a merge,
  // so this is the only record of one; a second mark counts once, at
  // read time.
  app.post("/view/:owner/:repo/node/:id/reverted", async (c) => {
    const owner = c.req.param("owner");
    const repo = c.req.param("repo");
    const resolved = resolveProject(owner, repo, c.req.routePath);
    if (!resolved.ok) {
      return simplePage(
        c,
        resolved.status === 500 ? "The view is not configured" : "Not found",
        resolved.message,
        resolved.status,
      );
    }
    const id = c.req.param("id");
    const back = nodePagePath(owner, repo, id);
    const form = await postedForm(c);
    const pr = formField(form, "pr");
    const store = projectStoreFn(owner, repo);
    try {
      const head = await store.read();
      if (head.state === null) {
        return simplePage(
          c,
          "Not found",
          `orchestration/state.json at ${head.sha} does not validate`,
          409,
          back,
        );
      }
      const node = head.state.nodes.find((n) => n.id === id);
      if (!node) {
        return simplePage(c, "Not found", `no node ${id}`, 404, back);
      }
      if (parsePullRequestRef(pr) === null) {
        return simplePage(
          c,
          "Not a pull request",
          `${JSON.stringify(pr)} is not owner/repo#number. Nothing was recorded.`,
          400,
          back,
        );
      }
      const named = head.state.tasks.some((t) => t.node === id && t.pr === pr);
      if (!named) {
        return simplePage(
          c,
          "Not a pull request of this node",
          `${pr} is not named by a task of ${id}. Nothing was recorded.`,
          400,
          back,
        );
      }
      const ts = now()
        .toISOString()
        .replace(/\.\d{3}Z$/, "Z");
      const result = await store.appendJournalLine(
        `${id}: ${pr} marked reverted`,
        () => prRevertedLine({ ts, node: id, pr }),
      );
      await checkFire(owner, repo);
      return writeAnswer(
        c,
        projectReader(owner, repo),
        result,
        head.state,
        id,
        null,
      );
    } catch (err) {
      return writeFailed(c, err, back);
    }
  });

  app.get("/view/:owner/:repo/task/:id", async (c) => {
    const owner = c.req.param("owner");
    const repo = c.req.param("repo");
    const resolved = resolveProject(owner, repo, c.req.routePath);
    if (!resolved.ok) {
      return simplePage(
        c,
        resolved.status === 500 ? "The view is not configured" : "Not found",
        resolved.message,
        resolved.status,
      );
    }
    const requestedRef = c.req.query("ref") || undefined;
    const id = c.req.param("id");
    const selfPath = taskPagePath(owner, repo, id);
    const read = await statePage(
      c,
      owner,
      repo,
      requestedRef,
      selfPath,
      resolved.projects,
    );
    if (!read.ok) return read.response;
    const { state } = stateAtPage(read.page.files.get(STATE_PATH)!);
    const task = state?.tasks.find((t) => t.id === id);
    if (state === null || task === undefined) {
      return notFoundPage(
        c,
        read.commit,
        selfPath,
        state === null
          ? `${STATE_PATH} at ${read.page.sha} does not validate; the plan tree lists the problems.`
          : `No task ${id} in ${STATE_PATH} at ${read.page.sha}.`,
        resolved.projects,
      );
    }
    return htmlResponse(
      c,
      renderTaskPage(state, task, read.commit, resolved.projects),
      200,
    );
  });

  // The improvement list (P5-N111, criterion 5): the project's open
  // entries, newest first.
  app.get("/view/:owner/:repo/improvements", async (c) => {
    const owner = c.req.param("owner");
    const repo = c.req.param("repo");
    const resolved = resolveProject(owner, repo, c.req.routePath);
    if (!resolved.ok) {
      return simplePage(
        c,
        resolved.status === 500 ? "The view is not configured" : "Not found",
        resolved.message,
        resolved.status,
      );
    }
    const requestedRef = c.req.query("ref") || undefined;
    const selfPath = improvementsPagePath(owner, repo);
    const read = await statePage(
      c,
      owner,
      repo,
      requestedRef,
      selfPath,
      resolved.projects,
    );
    if (!read.ok) return read.response;
    const { state } = stateAtPage(read.page.files.get(STATE_PATH)!);
    if (state === null) {
      return notFoundPage(
        c,
        read.commit,
        selfPath,
        `${STATE_PATH} at ${read.page.sha} does not validate; the plan tree lists the problems.`,
        resolved.projects,
      );
    }
    return htmlResponse(
      c,
      renderImprovementsPage(state, read.commit, resolved.projects),
      200,
    );
  });

  // The errors page (node P2-N266, specification §5): every
  // service-error journal line, newest first.
  app.get("/view/:owner/:repo/errors", async (c) => {
    const owner = c.req.param("owner");
    const repo = c.req.param("repo");
    const resolved = resolveProject(owner, repo, c.req.routePath);
    if (!resolved.ok) {
      return simplePage(
        c,
        resolved.status === 500 ? "The view is not configured" : "Not found",
        resolved.message,
        resolved.status,
      );
    }
    const requestedRef = c.req.query("ref") || undefined;
    const selfPath = errorsPagePath(owner, repo);
    const read = await statePage(
      c,
      owner,
      repo,
      requestedRef,
      selfPath,
      resolved.projects,
    );
    if (!read.ok) return read.response;
    const { state } = stateAtPage(read.page.files.get(STATE_PATH)!);
    const journalText = await readJournalTextOf(
      owner,
      repo,
      read.source,
      read.page,
      requestedRef === undefined,
    );
    const entries =
      journalText === null ? [] : parseServiceErrorLines(journalText);
    const killedRequestsClient = options.killedRequestsClient;
    const killed = killedRequestsClient
      ? await readKilledRequests(
          killedRequestsClient,
          process.env.AWS_LAMBDA_LOG_GROUP_NAME,
          () => now().getTime(),
          options.getRemainingTimeMs ??
            remainingTimeMs(c) ??
            (() => Number.POSITIVE_INFINITY),
        )
      : ({ ok: false, reason: "refused" } as const);
    return htmlResponse(
      c,
      renderErrorsPage(
        state,
        entries,
        journalText === null,
        read.commit,
        resolved.projects,
        killed,
      ),
      200,
    );
  });

  // The measures page (P5-N101, child 4, criterion 10): the project's
  // seven value measures, each as a trend over its five windows.
  app.get("/view/:owner/:repo/measures", async (c) => {
    const owner = c.req.param("owner");
    const repo = c.req.param("repo");
    const resolved = resolveProject(owner, repo, c.req.routePath);
    if (!resolved.ok) {
      return simplePage(
        c,
        resolved.status === 500 ? "The view is not configured" : "Not found",
        resolved.message,
        resolved.status,
      );
    }
    const requestedRef = c.req.query("ref") || undefined;
    const selfPath = measuresPagePath(owner, repo);
    const read = await statePage(
      c,
      owner,
      repo,
      requestedRef,
      selfPath,
      resolved.projects,
    );
    if (!read.ok) return read.response;
    const { state } = stateAtPage(read.page.files.get(STATE_PATH)!);
    if (state === null) {
      return notFoundPage(
        c,
        read.commit,
        selfPath,
        `${STATE_PATH} at ${read.page.sha} does not validate; the plan tree lists the problems.`,
        resolved.projects,
      );
    }
    // Read-only, as `readJournalTextOf` above reads two months: a
    // view page writes nothing, so it never needs `projectStoreFn`'s
    // own writer, which refuses to build with no GitHub App
    // configured (criterion 10 asks only that the figures show, not
    // that the view gain a write path it never had).
    let journalText = "";
    let month = now();
    for (let i = 0; i < RUN_JOURNAL_MONTHS; i += 1) {
      const text = await readOptionalAtPageSha(
        read.source,
        cache,
        read.page,
        journalPathFor(month),
      );
      journalText = (text ?? "") + journalText;
      month = previousMonth(month);
    }
    const { firedSession } = parseJournal(journalText);
    const improveSettings = parseImproveSettings(
      await readSettingsText(read.source, read.page.sha),
    );
    const windows = buildProjectMeasuresOverWindows(
      {
        state,
        journalText,
        stepOffered: parseStepOfferedLines(journalText),
        closeRefused: parseCloseRefusedLines(journalText),
        mergeRefused: parseMergeRefusedLines(journalText),
        firedSession,
        taskOpens: parseTaskOpens(journalText),
        viewSessionLabel: VIEW_SESSION,
        minimumPerCell: improveSettings.minimumPerCell,
      },
      now(),
    );
    return htmlResponse(
      c,
      renderMeasuresPage(windows, read.commit, resolved.projects),
      200,
    );
  });

  // The flows page (P5-N101, child 7, criterion 14): every flow the
  // state holds, its adherence, its median steps and minutes against
  // its bounds, and any run still going.
  app.get("/view/:owner/:repo/flows", async (c) => {
    const owner = c.req.param("owner");
    const repo = c.req.param("repo");
    const resolved = resolveProject(owner, repo, c.req.routePath);
    if (!resolved.ok) {
      return simplePage(
        c,
        resolved.status === 500 ? "The view is not configured" : "Not found",
        resolved.message,
        resolved.status,
      );
    }
    const requestedRef = c.req.query("ref") || undefined;
    const selfPath = flowsPagePath(owner, repo);
    const read = await statePage(
      c,
      owner,
      repo,
      requestedRef,
      selfPath,
      resolved.projects,
    );
    if (!read.ok) return read.response;
    const { state } = stateAtPage(read.page.files.get(STATE_PATH)!);
    if (state === null) {
      return notFoundPage(
        c,
        read.commit,
        selfPath,
        `${STATE_PATH} at ${read.page.sha} does not validate; the plan tree lists the problems.`,
        resolved.projects,
      );
    }
    // Read-only, as the measures page above is: no write path is
    // needed to show the figures.
    let journalText = "";
    let month = now();
    for (let i = 0; i < RUN_JOURNAL_MONTHS; i += 1) {
      const text = await readOptionalAtPageSha(
        read.source,
        cache,
        read.page,
        journalPathFor(month),
      );
      journalText = (text ?? "") + journalText;
      month = previousMonth(month);
    }
    const { firedSession } = parseJournal(journalText);
    const flows = buildAllFlowFigures(
      {
        state,
        journalText,
        stepOffered: parseStepOfferedLines(journalText),
        firedSession,
        taskOpens: parseTaskOpens(journalText),
      },
      now()
        .toISOString()
        .replace(/\.\d{3}Z$/, "Z"),
    );
    return htmlResponse(
      c,
      renderFlowsPage(flows, read.commit, resolved.projects),
      200,
    );
  });

  // A showcase entry's own bytes (P5-N056, criteria 2 to 4):
  // authenticated by `:token` alone, never the view cookie
  // (`SHOWCASE_FILE`'s doc comment, above). `:path` covers the whole
  // remainder, slashes included, so a relative reference from inside
  // a served HTML or SVG entry resolves to this same route, one
  // directory level at a time, and `:token` sits ahead of it, so it
  // survives that resolution (viewAuth.ts's `signShowcaseToken`).
  app.get("/view/:owner/:repo/showcase/:taskId/:token/:path{.+}", async (c) => {
    const owner = c.req.param("owner");
    const repo = c.req.param("repo");
    const resolved = resolveProject(owner, repo, c.req.routePath);
    if (!resolved.ok) {
      return simplePage(
        c,
        resolved.status === 500 ? "The view is not configured" : "Not found",
        resolved.message,
        resolved.status,
      );
    }
    const config = loadViewTokenConfig();
    if (!config.ok) {
      return simplePage(c, "The view is not configured", config.reason, 500);
    }
    const taskId = c.req.param("taskId");
    const token = c.req.param("token");
    if (
      !verifyShowcaseToken(
        config.viewToken,
        token,
        owner,
        repo,
        taskId,
        nowSeconds(now),
      )
    ) {
      return simplePage(
        c,
        "Not found",
        "This showcase link has expired or is not valid. Open the node panel again for a fresh one.",
        404,
      );
    }
    const path = c.req.param("path");
    const pathProblem = showcasePathProblem(path);
    if (pathProblem !== null) {
      return simplePage(c, "Not found", pathProblem, 404);
    }
    // Read-only, like every other page (statePage): no `GitWriter` is
    // built just to read a task, unlike `projectStoreFn`'s store.
    const read = await statePage(
      c,
      owner,
      repo,
      undefined,
      `/view/${owner}/${repo}/showcase/${taskId}`,
      resolved.projects,
    );
    if (!read.ok) return read.response;
    const { state } = stateAtPage(read.page.files.get(STATE_PATH)!);
    const task = state?.tasks.find((t) => t.id === taskId);
    const entries = task?.showcase ?? [];
    if (
      state === null ||
      task === undefined ||
      task.pr === null ||
      !showcasePathServable(entries, path)
    ) {
      return simplePage(
        c,
        "Not found",
        `No showcase file at ${JSON.stringify(path)} for ${taskId} in ${owner}/${repo}.`,
        404,
      );
    }
    const parsedRef = parsePullRequestRef(task.pr);
    if (parsedRef === null) {
      return simplePage(
        c,
        "Not found",
        `${task.pr} is not owner/repo#number`,
        404,
      );
    }
    let sha: string;
    try {
      const prState = await projectPullRequestsFn(
        parsedRef.owner,
        parsedRef.repo,
      ).get(task.pr);
      sha = prState.merged
        ? (prState.mergeCommitSha ?? prState.headSha)
        : prState.headSha;
    } catch (err) {
      return simplePage(
        c,
        "Read failed",
        `Could not read ${task.pr}'s state: ${err instanceof Error ? err.message : String(err)}.`,
        502,
      );
    }
    let bytes: Buffer;
    try {
      bytes = await showcaseFilesFn(parsedRef.owner, parsedRef.repo).readFile(
        parsedRef.owner,
        parsedRef.repo,
        sha,
        path,
        SHOWCASE_MAX_BYTES,
      );
    } catch (err) {
      if (err instanceof ShowcaseFileNotFoundError) {
        return simplePage(
          c,
          "Not found",
          `${path} is not in ${task.pr}'s tree at ${sha.slice(0, 7)}.`,
          404,
        );
      }
      if (err instanceof ShowcaseFileTooLargeError) {
        return simplePage(
          c,
          "Too large",
          `${path} is ${err.size} bytes, over the ${err.maxBytes}-byte showcase bound.`,
          404,
        );
      }
      return simplePage(
        c,
        "Read failed",
        `Could not read ${path} at ${sha.slice(0, 7)} from ${parsedRef.owner}/${parsedRef.repo}: ${err instanceof Error ? err.message : String(err)}.`,
        502,
      );
    }
    const headers: Record<string, string> = {
      "Content-Type": showcaseContentType(path),
      "Cache-Control": "private, no-store",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "SAMEORIGIN",
    };
    if (SHOWCASE_SANDBOXED_EXTENSIONS.has(showcaseExtension(path))) {
      // The sandbox directive, on the response itself, gives this
      // document an opaque origin — whether it is navigated to
      // directly or shown in a frame — so a script in it has no
      // access to the view's cookie or session, and no request it
      // makes can carry either (criterion 3; viewAuth.ts's
      // `signShowcaseToken` doc comment).
      headers["Content-Security-Policy"] = "sandbox allow-scripts";
    }
    return c.body(new Uint8Array(bytes), 200, headers);
  });

  // A signed-in request for any other `/view` path answers this page.
  app.get("/view/*", (c) =>
    simplePage(
      c,
      "No page here yet",
      "This view page does not exist in this version of the service.",
      404,
    ),
  );
}

/** The showcase link the node panel renders for one task's entry
 * (P5-N056): signed and scoped to the task and repository, with the
 * entry's own repo-relative path appended after the token so a
 * relative reference from inside it still resolves through this same
 * route (`SHOWCASE_FILE`'s doc comment). */
export function showcaseLinkPath(
  viewToken: string,
  owner: string,
  repo: string,
  taskId: string,
  path: string,
  nowSecondsValue: number,
): string {
  const token = signShowcaseToken(
    viewToken,
    owner,
    repo,
    taskId,
    nowSecondsValue,
  );
  return `/view/${owner}/${repo}/showcase/${taskId}/${token}/${path}`;
}
