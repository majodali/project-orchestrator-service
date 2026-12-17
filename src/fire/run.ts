/**
 * The fire check (P2-N048): the I/O glue around `decideFires`. Called
 * once after every write a session's tool call commits
 * (src/stateTools.ts) — never on a timer or a poll (criterion 1).
 * Reads the state and the settings at the commit the triggering write
 * just produced, decides what to fire and what to report, then writes
 * the journal's `fired` line *before* calling the endpoint (criterion
 * 2), records a 429's `Retry-After`, and opens a decision for whatever
 * the plan could not fire for lack of a configured task or too many
 * bare attempts (design 2 and 3).
 *
 * A failure anywhere here — an unreadable settings file, a network
 * error, a 500 from the endpoint — is swallowed by the caller, not by
 * this module: the triggering write already committed, so a fire that
 * fails leaves the plan correct and the work merely unstarted (design
 * 1), never a reason to fail the tool call that got us here.
 *
 * A role and repository with no scheduled task configured
 * (`no-task-configured`) is logged, not opened as a decision: D122
 * sets up only some role/repository pairs at first, so this is the
 * ordinary case for the rest, and an open decision would gate the
 * node for every session until the owner merely acknowledges it
 * (owner, 2026-11-24, the T250 rework). `too-many-attempts` is a real
 * anomaly — a node fired twice with nothing claiming it — and keeps
 * gating the node with a decision, as design 3's "the third case is
 * reported to the owner" already did.
 */

import { childrenOf, nodesById, openTaskByNode } from "../model/check.js";
import {
  nextDecisionId,
  offerOn,
  repositoryForStep,
  repositoryOf,
} from "../model/loop.js";
import type { Decision, State, Step } from "../model/schema.js";
import type { StateStore } from "../model/store.js";
import type { RunEndedLine, RunStartedLine } from "../model/runLedger.js";
import { recordServiceError } from "../model/writeLog.js";
import { parseStepOfferedLines } from "../model/measuresLedger.js";
import type { CheckRunsReader } from "../planRegister/commitChecks.js";
import {
  getDefaultCommitChecks,
  getDefaultCommitReader,
  getDefaultToolRun,
} from "../planRegister/defaultFetcher.js";
import { parsePullRequestRef } from "../planRegister/pullRequests.js";
import type { CommitReader } from "../planRegister/registerFetcher.js";
import type {
  ToolDispatch,
  ToolRunReader,
} from "../planRegister/toolRunClient.js";
import {
  AFTER_MERGE_TOOL_READ_CAP,
  openAfterMergeToolRuns,
  toolRunAgeMinutes,
} from "../toolRun/afterMerge.js";
import { parseToolRunJournal, toolRunClosedLine } from "../toolRun/ledger.js";
import { ensureToolRun } from "../toolRun/run.js";
import {
  ACKNOWLEDGE_ANSWER,
  decideFires,
  panelNodeIdOf,
  REPORT_QUESTION_PREFIX,
  runNowAnswerFor,
  type FireAttempt,
  type FireReport,
} from "./decide.js";
import { FireHttpError, type FireFn } from "./client.js";
import {
  lastLineDecisionClose,
  mergeWatchCloseLine,
  mergeWatchOpenLine,
  parseDecisionCloses,
  parseJournal,
  parseTaskOpens,
} from "./ledger.js";
import {
  ageMinutes,
  decideWatches,
  MERGE_WATCH_GRACE_MINUTES,
  MERGE_WATCH_READ_CAP,
  MERGE_WATCH_VERDICT_BOUND_MINUTES,
  openMergeWatches,
  type OpenMergeWatch,
  type WatchReadResult,
} from "./mergeWatch.js";
import { parseFireSettings, type FireRole } from "./settings.js";
import { parseWatchSettings } from "../watch/settings.js";
import { readSettingsText } from "../settingsFile.js";
import type { MailboxComments } from "../wake/mailboxComment.js";
import { ensureRunStarted, runBudgetFireCheck } from "./budgetRun.js";

export interface FireRuntime {
  /** Reads `orchestration/orchestrator.json` from the project's own,
   * coordinating repository (the only repository it lives in). */
  readonly settingsReader: CommitReader;
  readonly getToken: (secretName: string) => Promise<string>;
  readonly fire: FireFn;
  readonly now: () => Date;
  /** The merge watch's own GitHub reads (P2-N080), one repository at a
   * time, each defaulting to the production, GitHub-App-backed client
   * so a test can inject either without touching the other. */
  readonly getCommitChecks?: (owner: string, repo: string) => CheckRunsReader;
  readonly getCommitReader?: (owner: string, repo: string) => CommitReader;
  /** The run's own wake (P6-N010, criterion 9): the same mailbox
   * comment client `src/watch/run.ts` posts a watch's wake with. */
  readonly getMailboxComments?: (
    owner: string,
    repo: string,
  ) => MailboxComments;
  /** The after-merge tool point's own re-read of an already-dispatched
   * run (P6-N007, child A4), one repository at a time, defaulting to
   * the production, GitHub-App-backed client the same way
   * `getCommitChecks` and `getCommitReader` do. */
  readonly getToolRun?: (
    owner: string,
    repo: string,
  ) => ToolDispatch & ToolRunReader;
}

/** The text a fire carries (P2-N145): the node, the step and the
 * step's repository, and no commit — a fired session verifies a pull
 * request at its head, so the coordinating repository's state commit
 * served nothing and read, to a session in the step's own repository,
 * as a commit there. */
function fireText(attempt: FireAttempt): string {
  const base = `Node ${attempt.node.id}, step ${attempt.step}, repository ${attempt.repository}.`;
  // A higher review's own line (P6-N009, child A2, criterion 10):
  // names the target this fire actually used, `reviewer-higher` or
  // its `reviewer` fallback, so the fired session's own report is
  // never the only place that says which one ran.
  return attempt.higherReviewTarget === undefined
    ? base
    : `${base} This is a higher review, fired through the ${attempt.higherReviewTarget} target.`;
}

function isoNoMillis(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** Bounds a detail string the same way `src/fire/client.ts`'s
 * `safeText` bounds a response body (P2-N154, criterion 1): never the
 * full body, never a token. */
const DETAIL_BOUND = 500;

function boundedDetail(text: string): string {
  return text.length > DETAIL_BOUND ? text.slice(0, DETAIL_BOUND) : text;
}

/** What a fire's call failure says, beyond the 429 `FireHttpError`
 * already handles with its own line: the status when the failure was
 * an HTTP one, and a bounded reason — the response body when there was
 * one, else the error's own message. */
function describeCallFailure(err: unknown): {
  status: number | null;
  detail: string;
} {
  if (err instanceof FireHttpError) {
    return {
      status: err.status,
      detail: boundedDetail(err.body !== "" ? err.body : err.message),
    };
  }
  const message = err instanceof Error ? err.message : String(err);
  return { status: null, detail: boundedDetail(message) };
}

/** Writes the one line that tells a call failure, a sessionless
 * answer, or a session the journal never recorded, apart from an
 * ordinary bare attempt (P2-N154, criterion 1; the third reason,
 * P2-N252, criterion 1): tied to the `fired` line already written by
 * `ts`, `node`, `step` and `task`, the same way `fired-session` is. */
async function writeFireNoSessionLine(
  store: StateStore,
  attempt: FireAttempt,
  firedTs: string,
  outcome: {
    reason: "call-failed" | "no-session-id" | "session-unconfirmed";
    status: number | null;
    detail: string;
  },
): Promise<void> {
  await store.appendJournalLine(
    `fire-no-session ${attempt.node.id} ${attempt.step}`,
    () =>
      JSON.stringify({
        ts: firedTs,
        event: "fire-no-session",
        node: attempt.node.id,
        step: attempt.step,
        task: attempt.ref.trig,
        reason: outcome.reason,
        status: outcome.status,
        detail: outcome.detail,
      }),
  );
}

/** Appends the fire's `fired-session` line, retried once against any
 * failure (P2-N154, criterion 2) — not only the `GitConflictError`
 * `appendJournalLine` itself already retries internally, but a second,
 * independent attempt on top of that. If both attempts fail, the
 * endpoint's own answer is no longer only logged and lost (P2-N252,
 * criterion 1 and 3): the live journal showed several `fired` lines
 * with neither a `fired-session` nor a `fire-no-session` line after
 * them, and zero `fire-no-session` lines in the same month — the only
 * trace this double failure left was the function's own logs, which
 * the plan holds none of. A `fire-no-session` line with reason
 * `session-unconfirmed` now stands in its place, naming the session
 * the endpoint did answer, so a human reading the journal can still
 * find it, and `decideFires` (fire/decide.ts) treats the fire as
 * already answered rather than waiting `checkAfterMinutes` to find
 * out — the same bypass `call-failed` and `no-session-id` already
 * get. A later `task_next` from that session still finds no
 * `fired-session` line to match against `matchFiredFor` (ledger.ts)
 * and falls back to tree order, same as any unmatched candidate
 * (docs/process/how-we-work.md, The task loop); naming the session
 * here does not fix that match, only the record of what happened. */
async function appendFiredSessionWithRetry(
  store: StateStore,
  attempt: FireAttempt,
  firedTs: string,
  response: { claudeCodeSessionId: string; claudeCodeSessionUrl: string },
): Promise<void> {
  const buildLine = () =>
    JSON.stringify({
      ts: firedTs,
      event: "fired-session",
      node: attempt.node.id,
      step: attempt.step,
      task: attempt.ref.trig,
      sessionId: response.claudeCodeSessionId,
      sessionUrl: response.claudeCodeSessionUrl,
    });
  for (let attemptNo = 0; attemptNo < 2; attemptNo += 1) {
    try {
      await store.appendJournalLine(
        `fire-session ${attempt.node.id} ${attempt.step}`,
        buildLine,
      );
      return;
    } catch (err) {
      if (attemptNo === 1) {
        await recordServiceError(
          (message, buildJournalLine) =>
            store.appendJournalLine(message, buildJournalLine),
          "fire-session-append",
          err,
          { node: attempt.node.id, task: attempt.ref.trig },
        );
        try {
          await writeFireNoSessionLine(store, attempt, firedTs, {
            reason: "session-unconfirmed",
            status: null,
            detail: boundedDetail(
              `the endpoint answered session ${response.claudeCodeSessionId} ` +
                `(${response.claudeCodeSessionUrl}), but the journal append ` +
                `failed twice: ${err instanceof Error ? err.message : String(err)}`,
            ),
          });
        } catch (writeErr) {
          await recordServiceError(
            (message, buildJournalLine) =>
              store.appendJournalLine(message, buildJournalLine),
            "fire-no-session-fallback",
            writeErr,
            { node: attempt.node.id, task: attempt.ref.trig },
          );
        }
      }
    }
  }
}

/** Whether a fire's response answered a usable session identifier
 * (P2-N154, criterion 1): the typed `FireResponse` promises a string,
 * but nothing upstream of this module validates the endpoint's own
 * JSON, so a missing or empty field is read here rather than trusted. */
function hasSessionId(response: { claudeCodeSessionId: string }): boolean {
  return (
    typeof response.claudeCodeSessionId === "string" &&
    response.claudeCodeSessionId !== ""
  );
}

function hasOpenReport(state: State, nodeId: string): boolean {
  const prefix = REPORT_QUESTION_PREFIX["too-many-attempts"];
  return state.decisions.some(
    (d) =>
      d.node === nodeId && d.chosen === null && d.question.startsWith(prefix),
  );
}

/** Opens a decision for the one report reason that is a real anomaly
 * (`too-many-attempts`): a node fired twice with nothing claiming it.
 * `no-task-configured` never reaches here — see `runFireCheck` below. */
async function reportToOwner(
  store: StateStore,
  report: FireReport,
  session: string | null,
): Promise<void> {
  await store.write(
    `${report.node.id}: fire reported to the owner`,
    (state) => {
      const id = nextDecisionId(state);
      const decision: Decision = {
        id,
        node: report.node.id,
        question: `${REPORT_QUESTION_PREFIX[report.reason]}: ${report.detail}.`,
        options: [
          ACKNOWLEDGE_ANSWER,
          runNowAnswerFor(panelNodeIdOf(report.node)),
        ],
        default: ACKNOWLEDGE_ANSWER,
        chosen: null,
        decided: null,
        rationale:
          "Opened by the service's fire check (P2-N048, design 2 and 3).",
        standing: false,
        source: null,
      };
      state.decisions.push(decision);
      return {
        task: null,
        node: report.node.id,
        session,
        note: `fire reported on ${report.node.id} (${decision.id}): ${report.detail}`,
      };
    },
  );
}

/**
 * What `runFireCheck` already read, for `runMergeWatchCheck` to reuse
 * when it is called right after it in the same invocation (node
 * P2-N179, criterion 2, "one resolution of the default branch and
 * head for an invocation"): the two otherwise read the store's head
 * and its journal independently, moments apart, for no reason but
 * that they are separate functions. `journalText` is `null` only when
 * the fire settings were disabled before it was read — `sha`/`state`
 * are always set once the state itself validated.
 */
export interface FireCheckPreRead {
  readonly sha: string;
  readonly state: State;
  readonly journalText: string | null;
}

/**
 * Runs one fire check against the store's current head. `session` is
 * the session whose write this check follows — the one the `fired`
 * line and any report name, never the session a fire goes on to
 * create. Answers what it read, for `runMergeWatchCheck`'s own
 * `preRead` (above); `null` only when the state itself did not
 * validate, which also means the whole check already gave up.
 */
export async function runFireCheck(
  store: StateStore,
  runtime: FireRuntime,
  trigger: { session: string | null },
): Promise<FireCheckPreRead | null> {
  const read = await store.read();
  if (read.state === null) return null;
  const state = read.state;

  const settingsText = await readSettingsText(runtime.settingsReader, read.sha);
  const settings = parseFireSettings(settingsText);
  if (!settings.enabled) {
    return { sha: read.sha, state, journalText: null };
  }

  const journalText = await store.readJournalAt(read.sha);
  const { fired, fire429, firedSession, fireNoSession } =
    parseJournal(journalText);
  const decisionCloses = parseDecisionCloses(journalText);
  const lastDecisionClose = lastLineDecisionClose(journalText);
  const taskOpens = parseTaskOpens(journalText);
  const now = runtime.now();

  // The run and its budget (P6-N010): stops firing under a reached
  // budget's own node and descendants, before deciding what to fire —
  // never anywhere else (criterion 7).
  const watchSettings = parseWatchSettings(settingsText);
  const { stoppedUnder, runStarted, runEnded } = await runBudgetFireCheck(
    store,
    state,
    read.sha,
    {
      watchSettings,
      getMailboxComments: runtime.getMailboxComments,
      now,
      session: trigger.session,
    },
  );

  const plan = decideFires(
    state,
    settings,
    fired,
    fire429,
    now,
    decisionCloses,
    lastDecisionClose,
    firedSession,
    taskOpens,
    fireNoSession,
    stoppedUnder,
  );

  for (const report of plan.reports) {
    if (report.reason === "no-task-configured") {
      // The ordinary case while D122 leaves most role/repository
      // pairs unconfigured: logged for the owner to see in the
      // function's logs, never a decision that would gate the node
      // for every session until merely acknowledged.
      console.log(`fire: ${report.node.id} not fired: ${report.detail}`);
      continue;
    }
    if (hasOpenReport(state, report.node.id)) continue;
    await reportToOwner(store, report, trigger.session);
  }

  for (const attempt of plan.attempts) {
    await executeFireAttempt(
      store,
      runtime,
      state,
      attempt,
      trigger,
      now,
      runStarted,
      runEnded,
      journalText,
    );
  }
  return { sha: read.sha, state, journalText };
}

/** What one fire attempt's own call answered — read back by the view's
 * "Fire again" button (node P5-N100, criterion 4) to know whether a
 * retry is even worth offering, though the journal lines this writes
 * are what the panel actually reads. */
export type FireAttemptOutcome =
  "fired-session" | "fire-429" | "fired-no-session";

/** How long `nodeId`/`step` had stood offered, whole seconds, to
 * `now` (node P2-N293, criterion 8): the last matching `step-offered`
 * line in `journalText`, or `undefined` when there is none (`null`
 * `journalText`, or no matching line — an earlier month's own line,
 * say). */
function offeredForSecondsAt(
  journalText: string | null,
  nodeId: string,
  step: Step,
  now: Date,
): number | undefined {
  if (journalText === null) return undefined;
  const offered = parseStepOfferedLines(journalText).filter(
    (line) => line.node === nodeId && line.step === step,
  );
  if (offered.length === 0) return undefined;
  const last = offered[offered.length - 1]!;
  return Math.round((now.getTime() - Date.parse(last.ts)) / 1000);
}

/**
 * Runs one fire attempt start to finish: the `fired` line, the
 * endpoint call, and whichever of `fired-session`, `fire-429` or
 * `fire-no-session` the call's answer decides — exactly the body
 * `runFireCheck`'s own loop ran inline until node P5-N100 pulled it out
 * so the view's "Fire again" button (`runFireAgain`, below) could run
 * the same sequence for one attempt the owner chose by hand, bypassing
 * `decideFires`' bare-attempt policy entirely (the owner's retry is
 * never a bare attempt to count).
 *
 * `journalText` is what `runFireCheck` already read for its own
 * decision (node P2-N293, criterion 8, specification §6): costs no
 * extra call there, so `offeredForSeconds` is written for every fire
 * that loop makes, a tick's own included. `runFireAgain`'s own direct
 * call passes none — the owner's manual retry reads no journal of its
 * own — so its `fired` line simply omits the field, which
 * `parseJournal` already accepts.
 */
export async function executeFireAttempt(
  store: StateStore,
  runtime: FireRuntime,
  state: State,
  attempt: FireAttempt,
  trigger: { session: string | null },
  now: Date,
  runStarted: RunStartedLine[],
  runEnded: readonly RunEndedLine[],
  journalText: string | null = null,
): Promise<FireAttemptOutcome> {
  // The run starts lazily, at the first fire under its budgeted
  // node (P6-N010, criterion 8): a no-op under no budget, or once
  // one is already active.
  await ensureRunStarted(
    store,
    state,
    attempt.node.id,
    runStarted,
    runEnded,
    now,
  );
  // Written before the HTTP call (criterion 2): a crash between the
  // two loses a fire rather than risking a second one for the same
  // attempt.
  const firedTs = isoNoMillis(now);
  const offeredForSeconds = offeredForSecondsAt(
    journalText,
    attempt.node.id,
    attempt.step,
    now,
  );
  await store.appendJournalLine(`fire ${attempt.node.id} ${attempt.step}`, () =>
    JSON.stringify({
      ts: firedTs,
      event: "fired",
      node: attempt.node.id,
      step: attempt.step,
      task: attempt.ref.trig,
      session: trigger.session,
      offeredForSeconds,
    }),
  );
  let response: Awaited<ReturnType<typeof runtime.fire>> | undefined;
  try {
    const token = await runtime.getToken(attempt.ref.secret);
    response = await runtime.fire(attempt.ref.trig, token, fireText(attempt));
  } catch (err) {
    if (err instanceof FireHttpError && err.status === 429) {
      const retryAfterSeconds = err.retryAfterSeconds ?? 3600;
      const retryAfter = new Date(
        now.getTime() + retryAfterSeconds * 1000,
      ).toISOString();
      await store.appendJournalLine(`fire 429 ${attempt.ref.trig}`, () =>
        JSON.stringify({
          ts: runtime
            .now()
            .toISOString()
            .replace(/\.\d{3}Z$/, "Z"),
          event: "fire-429",
          task: attempt.ref.trig,
          retryAfter,
        }),
      );
      return "fire-429";
    }
    // Any other failure (network, 4xx/5xx besides 429): the fired
    // line already written stands, and the next write's fire
    // check may try this node and step again, subject to the same
    // checkAfterMinutes and twice-since-last-close rules. Which
    // kind of failure this was is recorded here, where `fire-429`
    // does not already say so (P2-N154, criterion 1).
    const { status, detail } = describeCallFailure(err);
    await writeFireNoSessionLine(store, attempt, firedTs, {
      reason: "call-failed",
      status,
      detail,
    });
    return "fired-no-session";
  }

  if (!hasSessionId(response)) {
    await writeFireNoSessionLine(store, attempt, firedTs, {
      reason: "no-session-id",
      status: null,
      detail: "the endpoint answered with no session identifier",
    });
    return "fired-no-session";
  }

  // Tied to the `fired` line just written by matching `ts`, `node`,
  // `step` and `task`: the session a fire started (provenance gap
  // D127 / P2-N047's record; owner, 2026-11-24, note (b)). Today
  // that identifier was discarded.
  await appendFiredSessionWithRetry(store, attempt, firedTs, response);
  return "fired-session";
}

/**
 * The view's "Fire again" button (node P5-N100, criteria 3 and 4): one
 * attempt, chosen by the owner, for a node and step that still offers
 * it — never `decideFires`' own candidate order or its bare-attempt
 * caps, which govern the service's unattended fires, not an explicit
 * retry the owner just pressed. Refuses with a plain reason rather
 * than firing anything when the node no longer offers the step, when
 * firing is disabled, or when no scheduled task is configured for the
 * role and repository.
 */
export type FireAgainResult =
  | { readonly ok: true; readonly outcome: FireAttemptOutcome }
  | { readonly ok: false; readonly reason: string };

export async function runFireAgain(
  store: StateStore,
  runtime: FireRuntime,
  nodeId: string,
  step: Step,
  trigger: { session: string | null },
): Promise<FireAgainResult> {
  const read = await store.read();
  if (read.state === null) {
    return { ok: false, reason: "the state could not be read" };
  }
  const state = read.state;
  const byId = nodesById(state);
  const node = byId.get(nodeId);
  if (!node) {
    return { ok: false, reason: `${nodeId} does not exist` };
  }
  const children = childrenOf(state);
  const openTasks = openTaskByNode(state);
  const offer = offerOn(node, state, byId, children, openTasks);
  if (!offer.offered || !offer.steps.includes(step)) {
    return { ok: false, reason: `${nodeId} no longer offers ${step}` };
  }
  const settingsText = await readSettingsText(runtime.settingsReader, read.sha);
  const settings = parseFireSettings(settingsText);
  if (!settings.enabled) {
    return { ok: false, reason: "firing is switched off" };
  }
  // offerOn only ever answers a step from STEP_ROLES, whose three
  // values are exactly FireRole's (the same cast decide.ts's own
  // candidate loop makes).
  const role = offer.role as FireRole;
  const repository = repositoryForStep(node, step, state);
  const ref = settings.repositories.get(repository)?.[role];
  if (ref === undefined) {
    return {
      ok: false,
      reason: `no scheduled task is configured for ${role} in ${repository}`,
    };
  }
  const now = runtime.now();
  const watchSettings = parseWatchSettings(settingsText);
  const { stoppedUnder, runStarted, runEnded } = await runBudgetFireCheck(
    store,
    state,
    read.sha,
    {
      watchSettings,
      getMailboxComments: runtime.getMailboxComments,
      now,
      session: trigger.session,
    },
  );
  if (stoppedUnder.has(nodeId)) {
    return { ok: false, reason: `${nodeId} is stopped under a reached budget` };
  }
  const attempt: FireAttempt = { node, step, role, repository, ref };
  const outcome = await executeFireAttempt(
    store,
    runtime,
    state,
    attempt,
    trigger,
    now,
    runStarted,
    runEnded,
  );
  return { ok: true, outcome };
}

/**
 * The merge watch and its report (P2-N080, C1). Runs at the same two
 * places `runFireCheck` runs — after a committing write, and on the
 * view's own write — and nowhere else: no timer, no poll, and never
 * gated by the fire settings' `enabled` (F7), since a watch must
 * report with firing switched off. The open watches derive from the
 * journal alone; nothing is added to `orchestration/state.json`.
 */

/** The three options every merge-watch report offers the owner, and
 * its default. */
export const RERUN_ANSWER = "rerun the failed run";
export const ADD_NODE_ANSWER = "add a node for the fix";
export const ACCEPT_ANSWER = "accept that the commit is not live";

/** The start of the question a merge watch's report opens as a
 * decision: a failed check, or one still unread at the verdict bound
 * or the read cap. Shared with the second guard below, which
 * recognises such a decision by its question, not only by the event
 * that would otherwise reopen it. Exported for the triager's own
 * "a failed check after a merge" event (P5-N044, `src/triager/decide.ts`),
 * which recognises a merge-watch report the same way. */
export const FAILED_PREFIX = "Post-merge check failed";
export const UNREAD_PREFIX = "Post-merge check unread";

function watchKey(repository: string, sha: string): string {
  return `${repository}@${sha}`;
}

function splitRepository(repository: string): { owner: string; repo: string } {
  const [owner, repo] = repository.split("/");
  return { owner: owner!, repo: repo! };
}

/** The second guard against a duplicate report (criterion 11): none
 * opens while an open decision on `node` already has a question
 * beginning with `prefix` and naming `sha` — the backstop for a crash
 * between opening the decision and writing the closing line that
 * would otherwise make this watch look open again. */
function hasOpenMergeWatchDecision(
  state: State,
  node: string,
  prefix: string,
  sha: string,
): boolean {
  return state.decisions.some(
    (d) =>
      d.node === node &&
      d.chosen === null &&
      d.question.startsWith(prefix) &&
      d.question.includes(sha),
  );
}

/** Opens one decision on `node`, the way `reportToOwner` opens a fire
 * report, and answers its new identifier: the closing line names it
 * (criterion 10). The caller has already run the second guard above. */
async function openMergeWatchReport(
  store: StateStore,
  node: string,
  question: string,
  rationale: string,
  session: string | null,
): Promise<string> {
  let decisionId = "";
  await store.write(`${node}: post-merge check reported`, (state) => {
    const decision: Decision = {
      id: nextDecisionId(state),
      node,
      question,
      options: [RERUN_ANSWER, ADD_NODE_ANSWER, ACCEPT_ANSWER],
      default: RERUN_ANSWER,
      chosen: null,
      decided: null,
      rationale,
      standing: false,
      source: null,
    };
    state.decisions.push(decision);
    decisionId = decision.id;
    return {
      task: null,
      node,
      session,
      note: `post-merge check reported on ${node} (${decision.id}): ${question}`,
    };
  });
  return decisionId;
}

/** One decision with no single node, for the read cap's own report
 * (criterion 14): several watches, on nodes that need not share one,
 * left unread by the cap. */
async function openMergeWatchCapReport(
  store: StateStore,
  count: number,
  session: string | null,
): Promise<void> {
  const question = `${UNREAD_PREFIX}: the read cap (at most ${MERGE_WATCH_READ_CAP} per check) left ${count} merge watch(es) unread past the verdict bound, with no GitHub call made for them`;
  await store.write(`merge watch: read cap reported`, (state) => {
    const decision: Decision = {
      id: nextDecisionId(state),
      node: null,
      question,
      options: [ACKNOWLEDGE_ANSWER],
      default: ACKNOWLEDGE_ANSWER,
      chosen: null,
      decided: null,
      rationale:
        "Opened by the service's merge watch check (P2-N080, criterion 14).",
      standing: false,
      source: null,
    };
    state.decisions.push(decision);
    return {
      task: null,
      node: null,
      session,
      note: `merge watch read cap reported (${decision.id}): ${count} unread`,
    };
  });
}

/** Whether `sha` is still the default branch's head of `repository`,
 * or null when that could not be told — read only on the failing path
 * (F9), and never lets an unreadable default branch fail the check. */
async function stillDefaultHead(
  getCommitReader: (owner: string, repo: string) => CommitReader,
  repository: string,
  sha: string,
): Promise<boolean | null> {
  try {
    const { owner, repo } = splitRepository(repository);
    const resolved = await getCommitReader(owner, repo).resolveRef();
    return resolved.sha === sha;
  } catch {
    return null;
  }
}

function headNote(stillHead: boolean | null): string {
  if (stillHead === null) {
    return "Whether that commit is still the default branch's head could not be read.";
  }
  return stillHead
    ? "That commit is still the default branch's head."
    : "That commit is no longer the default branch's head.";
}

function failingList(
  failing: readonly { name: string; detailsUrl: string | null }[],
): string {
  return failing
    .map((f) => `${f.name} (${f.detailsUrl ?? "no run URL"})`)
    .join("; ");
}

/**
 * Opens one `merge-watch` line per merge commit the tool call just
 * made (P2-N080, criterion 2): called after the write that merged them
 * has committed, and before the fire check. `repository` comes from
 * each merge's own pull request ref, never from configuration or from
 * the node (criterion 18, D067).
 */
export async function appendMergeWatchLines(
  store: StateStore,
  mergeCommits: readonly { ref: string; sha: string }[],
  node: string,
  task: string | null,
  session: string | null,
  now: Date,
): Promise<void> {
  const ts = now.toISOString().replace(/\.\d{3}Z$/, "Z");
  for (const mc of mergeCommits) {
    const parsed = parsePullRequestRef(mc.ref);
    const repository = parsed ? `${parsed.owner}/${parsed.repo}` : mc.ref;
    await store.appendJournalLine(`${node}: merge watch opened`, () =>
      mergeWatchOpenLine({
        ts,
        repository,
        sha: mc.sha,
        pr: mc.ref,
        node,
        task,
        session,
      }),
    );
  }
}

/** What a merge watch's close tells a caller that cares about "checks
 * finish", never about `merge-watch-unread` (not finished). Threaded
 * through `onResolved` below rather than handled inside `closeWatch`
 * itself, so the merge watch stays ignorant of the watch tier
 * (P5-N043, "one of the node's pull requests merges, or its checks
 * finish"). */
export type MergeWatchOutcome = "passed" | "failed" | "none";

function outcomeOf(event: string): MergeWatchOutcome | null {
  if (event === "merge-watch-passed") return "passed";
  if (event === "merge-watch-failed") return "failed";
  if (event === "merge-watch-none") return "none";
  return null;
}

/**
 * Runs one merge watch check against the store's current head
 * (P2-N080, C1). `session` is the session whose write this check
 * follows, recorded on any decision it opens — never the session a
 * rerun would go on to create. `onResolved`, when given, is called
 * for every watch that closes passed, failed or none (P5-N043): the
 * `pull-request` condition's "or its checks finish" half.
 *
 * `preRead`, when given, is what a `runFireCheck` run right before
 * this one in the same invocation already read (node P2-N179,
 * criterion 2): its `sha`/`state` are always reused, skipping this
 * check's own head resolution and state read; its `journalText` is
 * reused too when set — `null` only when the fire settings were
 * disabled before `runFireCheck` read the journal, in which case this
 * check still reads it itself, just not the state.
 */
export async function runMergeWatchCheck(
  store: StateStore,
  runtime: FireRuntime,
  trigger: { session: string | null },
  onResolved?: (node: string, outcome: MergeWatchOutcome) => Promise<void>,
  preRead?: FireCheckPreRead,
): Promise<void> {
  let sha: string;
  let state: State;
  if (preRead) {
    sha = preRead.sha;
    state = preRead.state;
  } else {
    const read = await store.read();
    if (read.state === null) return;
    sha = read.sha;
    state = read.state;
  }

  const journalText = preRead?.journalText ?? (await store.readJournalAt(sha));
  const { mergeWatchOpens, mergeWatchCloses } = parseJournal(journalText);
  const watches = openMergeWatches(mergeWatchOpens, mergeWatchCloses);
  if (watches.length === 0) return; // no watch open: no GitHub call (criterion 7)

  const now = runtime.now();
  const getChecks = runtime.getCommitChecks ?? getDefaultCommitChecks;
  const getCommitReader = runtime.getCommitReader ?? getDefaultCommitReader;

  const admitted = watches.slice(0, MERGE_WATCH_READ_CAP);
  const overflow = watches.slice(MERGE_WATCH_READ_CAP);

  const reads = new Map<string, WatchReadResult>();
  for (const watch of admitted) {
    try {
      const { owner, repo } = splitRepository(watch.repository);
      const runs = await getChecks(owner, repo).listCheckRuns(
        owner,
        repo,
        watch.sha,
      );
      reads.set(watchKey(watch.repository, watch.sha), toReadResult(runs));
    } catch {
      // A failure to read GitHub never fails this check, closes no
      // watch and opens no decision (criterion 16): the next check
      // tries again.
      reads.set(watchKey(watch.repository, watch.sha), {
        state: "unreadable",
      });
    }
  }

  for (const decided of decideWatches(admitted, now, reads)) {
    if (decided.close === null) continue;
    await closeWatch(
      store,
      state,
      decided.watch,
      decided.close,
      now,
      getCommitReader,
      trigger.session,
    );
    const outcome = outcomeOf(decided.close.event);
    if (outcome !== null && onResolved !== undefined) {
      await onResolved(decided.watch.node, outcome);
    }
  }

  // The read cap leaves `overflow` unread; one left past the verdict
  // bound closes with no GitHub call, batched into one report
  // (criterion 14) rather than one per watch.
  const cappedUnread = overflow.filter(
    (w) => ageMinutes(w, now) >= MERGE_WATCH_VERDICT_BOUND_MINUTES,
  );
  for (const watch of cappedUnread) {
    await store.appendJournalLine(`${watch.node}: merge watch unread`, () =>
      mergeWatchCloseLine({
        ts: now.toISOString().replace(/\.\d{3}Z$/, "Z"),
        event: "merge-watch-unread",
        repository: watch.repository,
        sha: watch.sha,
        reason: "count",
      }),
    );
  }
  if (cappedUnread.length > 0) {
    await openMergeWatchCapReport(store, cappedUnread.length, trigger.session);
  }
}

/** The raw check runs a read answered, reduced to what `decideWatches`
 * needs: the same four-state classification `summarizeCheckRuns` uses
 * (none/running/passing/failing), but keeping each failing run's
 * `details_url` (F8), through a shape of its own rather than widening
 * `CheckSummary`. */
function toReadResult(
  runs: readonly {
    name: string;
    status: string;
    conclusion: string | null;
    detailsUrl: string | null;
  }[],
): WatchReadResult {
  if (runs.length === 0) return { state: "none" };
  const FAILED = new Set([
    "failure",
    "timed_out",
    "cancelled",
    "action_required",
  ]);
  const failing = runs.filter(
    (r) => r.conclusion !== null && FAILED.has(r.conclusion),
  );
  if (failing.length > 0) {
    return {
      state: "failing",
      failing: failing.map((r) => ({ name: r.name, detailsUrl: r.detailsUrl })),
    };
  }
  if (runs.some((r) => r.status !== "completed")) return { state: "running" };
  return { state: "passing" };
}

type WatchClose =
  | { event: "merge-watch-passed" }
  | {
      event: "merge-watch-failed";
      failing: readonly { name: string; detailsUrl: string | null }[];
    }
  | { event: "merge-watch-none" }
  | { event: "merge-watch-unread"; reason: "running" };

/** Closes one watch (criteria 2, 9, 11 and 13): the closing journal
 * line, and — for `failed` or an unread `running` — the one decision
 * it reports, each guarded against a duplicate by the open decision
 * already on the node (the second guard; the first is the closing line
 * itself, which keeps a closed watch from being considered again). */
async function closeWatch(
  store: StateStore,
  state: State,
  watch: OpenMergeWatch,
  close: WatchClose,
  now: Date,
  getCommitReader: (owner: string, repo: string) => CommitReader,
  session: string | null,
): Promise<void> {
  const ts = now.toISOString().replace(/\.\d{3}Z$/, "Z");

  if (
    close.event === "merge-watch-passed" ||
    close.event === "merge-watch-none"
  ) {
    await store.appendJournalLine(`${watch.node}: merge watch closed`, () =>
      mergeWatchCloseLine({
        ts,
        event: close.event,
        repository: watch.repository,
        sha: watch.sha,
      }),
    );
    return;
  }

  if (close.event === "merge-watch-failed") {
    if (
      hasOpenMergeWatchDecision(state, watch.node, FAILED_PREFIX, watch.sha)
    ) {
      // The decision from an earlier, interrupted close already
      // stands (criterion 11): just record that this watch is closed.
      await store.appendJournalLine(`${watch.node}: merge watch closed`, () =>
        mergeWatchCloseLine({
          ts,
          event: "merge-watch-failed",
          repository: watch.repository,
          sha: watch.sha,
        }),
      );
      return;
    }
    const stillHead = await stillDefaultHead(
      getCommitReader,
      watch.repository,
      watch.sha,
    );
    const question =
      `${FAILED_PREFIX}: repository ${watch.repository}, commit ${watch.sha}, ` +
      `pull request ${watch.pr} merged, node ${watch.node} completed. ` +
      `Failing: ${failingList(close.failing)}. ${headNote(stillHead)}`;
    const decisionId = await openMergeWatchReport(
      store,
      watch.node,
      question,
      "Opened by the service's merge watch check (P2-N080, criterion 9).",
      session,
    );
    await store.appendJournalLine(`${watch.node}: merge watch closed`, () =>
      mergeWatchCloseLine({
        ts,
        event: "merge-watch-failed",
        repository: watch.repository,
        sha: watch.sha,
        decision: decisionId,
        failing: close.failing,
      }),
    );
    return;
  }

  // merge-watch-unread, reason "running"
  if (hasOpenMergeWatchDecision(state, watch.node, UNREAD_PREFIX, watch.sha)) {
    await store.appendJournalLine(`${watch.node}: merge watch closed`, () =>
      mergeWatchCloseLine({
        ts,
        event: "merge-watch-unread",
        repository: watch.repository,
        sha: watch.sha,
        reason: "running",
      }),
    );
    return;
  }
  const question =
    `${UNREAD_PREFIX}: repository ${watch.repository}, commit ${watch.sha}, ` +
    `pull request ${watch.pr} merged, node ${watch.node} completed. ` +
    `Its checks were still running ${MERGE_WATCH_VERDICT_BOUND_MINUTES} minutes after the merge.`;
  const decisionId = await openMergeWatchReport(
    store,
    watch.node,
    question,
    "Opened by the service's merge watch check (P2-N080, criterion 13).",
    session,
  );
  await store.appendJournalLine(`${watch.node}: merge watch closed`, () =>
    mergeWatchCloseLine({
      ts,
      event: "merge-watch-unread",
      repository: watch.repository,
      sha: watch.sha,
      reason: "running",
      decision: decisionId,
    }),
  );
}

/**
 * The after-merge tool point's own lazy verdict read (P6-N007, child
 * A4; docs/specs/p6-n007-tool-points-in-the-service.md, Criteria of
 * child A4, criteria 4 to 7). Runs at the same two places
 * `runMergeWatchCheck` runs — after a committing write, and on the
 * view's own write — and nowhere else, never gated by the fire
 * settings' `enabled`, for the same reason the merge watch is not.
 * The open runs derive from the tool-run journal alone, dispatched
 * earlier by `dispatchAfterMergeTools`
 * (`src/toolRun/afterMergeDispatch.ts`) beside `appendMergeWatchLines`;
 * nothing here ever dispatches. `preRead`, when given, saves this
 * check its own head resolution, state and (when set) journal read,
 * the same way `runMergeWatchCheck`'s own does.
 */

/** The start of the question a failed or unread after-merge tool's
 * own report opens as a decision, so the owner's view and the
 * triager can tell it apart from a merge watch's own
 * `FAILED_PREFIX`/`UNREAD_PREFIX` report, which is about the
 * repository's own checks, not a custom tool. */
export const TOOL_FAILED_PREFIX = "Post-merge tool failed";
export const TOOL_UNREAD_PREFIX = "Post-merge tool unread";

/** One decision with no single node, for the after-merge tool read
 * cap's own report (criterion 7): several runs, on nodes that need
 * not share one, left unread by the cap — the merge watch's own
 * `openMergeWatchCapReport`, worded for a tool run rather than a
 * check. */
async function openAfterMergeToolCapReport(
  store: StateStore,
  count: number,
  session: string | null,
): Promise<void> {
  const question = `${TOOL_UNREAD_PREFIX}: the read cap (at most ${AFTER_MERGE_TOOL_READ_CAP} per check) left ${count} after-merge tool run(s) unread past the verdict bound, with no GitHub call made for them`;
  await store.write(`merge watch: read cap reported`, (state) => {
    const decision: Decision = {
      id: nextDecisionId(state),
      node: null,
      question,
      options: [ACKNOWLEDGE_ANSWER],
      default: ACKNOWLEDGE_ANSWER,
      chosen: null,
      decided: null,
      rationale:
        "Opened by the service's after-merge tool check (P6-N007, child A4, criterion 7).",
      standing: false,
      source: null,
    };
    state.decisions.push(decision);
    return {
      task: null,
      node: null,
      session,
      note: `after-merge tool read cap reported (${decision.id}): ${count} unread`,
    };
  });
}

export async function runAfterMergeToolCheck(
  store: StateStore,
  runtime: FireRuntime,
  trigger: { session: string | null },
  preRead?: FireCheckPreRead,
): Promise<void> {
  let state: State;
  if (preRead) {
    state = preRead.state;
  } else {
    const read = await store.read();
    if (read.state === null) return;
    state = read.state;
  }

  const journalText =
    preRead?.journalText ?? (await store.readJournalAt(await store.headSha()));
  const { opens, closes } = parseToolRunJournal(journalText);
  const openRuns = openAfterMergeToolRuns(opens, closes);
  if (openRuns.length === 0) return; // no run open: no GitHub call (criterion 8)

  const now = runtime.now();
  const getToolRunClient = runtime.getToolRun ?? getDefaultToolRun;

  const admitted = openRuns.slice(0, AFTER_MERGE_TOOL_READ_CAP);
  const overflow = openRuns.slice(AFTER_MERGE_TOOL_READ_CAP);

  for (const run of admitted) {
    const age = toolRunAgeMinutes(run, now);
    // Below the grace, a run just dispatched this same request has had
    // no time to register on GitHub yet (the same reason the merge
    // watch's own grace exists): left for a later check, with no read
    // spent on it this time.
    if (age < MERGE_WATCH_GRACE_MINUTES) continue;
    const node = state.nodes.find((n) => n.id === run.node);
    if (node === undefined) continue; // the node is gone; nothing to report against
    const repository = repositoryOf(node, state);
    const { owner, repo } = splitRepository(repository);
    const client = getToolRunClient(owner, repo);
    let outcome;
    try {
      outcome = await ensureToolRun(
        {
          dispatch: client,
          read: client,
          readJournal: async () => journalText,
          appendJournalLine: (message, buildLine) =>
            store.appendJournalLine(message, buildLine),
          now: () => now,
        },
        {
          owner,
          repo,
          workflowFile: run.workflow,
          node: run.node,
          task: run.task,
          point: "afterMerge",
          subjectCommit: run.subjectCommit,
          dispatchedRef: run.dispatchedRef,
        },
      );
    } catch (err) {
      await recordServiceError(
        (message, buildLine) => store.appendJournalLine(message, buildLine),
        "after-merge-tool-check",
        err,
        { node: run.node, task: run.task },
      );
      continue; // left open; the next check tries again
    }
    if (outcome.kind === "passed") continue; // ensureToolRun already closed it
    if (outcome.kind === "failed") {
      // ensureToolRun already wrote the `failed` close; this opens the
      // one decision it carries (criterion 5).
      const question =
        `${TOOL_FAILED_PREFIX}: repository ${repository}, workflow ${run.workflow}, ` +
        `run ${outcome.runUrl ?? "no run URL"}, conclusion ${outcome.conclusion}. ` +
        `Node ${run.node} merged.`;
      await openMergeWatchReport(
        store,
        run.node,
        question,
        "Opened by the service's after-merge tool check (P6-N007, child A4, criterion 5).",
        trigger.session,
      );
      continue;
    }
    // Still pending: nothing closes before the verdict bound (criterion
    // 4), as the merge watch's own grace and bound keep it from closing
    // too early either.
    if (age < MERGE_WATCH_VERDICT_BOUND_MINUTES) continue;
    const ts = isoNoMillis(now);
    if (outcome.found) {
      const question =
        `${TOOL_UNREAD_PREFIX}: repository ${repository}, workflow ${run.workflow}. ` +
        `Node ${run.node} merged. Its run was still running ` +
        `${MERGE_WATCH_VERDICT_BOUND_MINUTES} minutes after the merge.`;
      await openMergeWatchReport(
        store,
        run.node,
        question,
        "Opened by the service's after-merge tool check (P6-N007, child A4, criterion 6).",
        trigger.session,
      );
      await store.appendJournalLine(`${run.node}: tool run closed`, () =>
        toolRunClosedLine({
          ts,
          identifier: run.identifier,
          verdict: "unread",
        }),
      );
    } else {
      await store.appendJournalLine(`${run.node}: tool run closed`, () =>
        toolRunClosedLine({ ts, identifier: run.identifier, verdict: "none" }),
      );
    }
  }

  // The read cap leaves `overflow` unread; one left past the verdict
  // bound closes with no GitHub call, batched into one report
  // (criterion 7) rather than one per run.
  const cappedUnread = overflow.filter(
    (r) => toolRunAgeMinutes(r, now) >= MERGE_WATCH_VERDICT_BOUND_MINUTES,
  );
  for (const run of cappedUnread) {
    await store.appendJournalLine(`${run.node}: tool run unread (cap)`, () =>
      toolRunClosedLine({
        ts: isoNoMillis(now),
        identifier: run.identifier,
        verdict: "unread",
      }),
    );
  }
  if (cappedUnread.length > 0) {
    await openAfterMergeToolCapReport(
      store,
      cappedUnread.length,
      trigger.session,
    );
  }
}
