/**
 * The run and its budget (docs/process/runs.md; P6-N010): the I/O
 * glue around `src/model/run.ts`, run from `runFireCheck` just before
 * it decides what to fire — a reached budget stops firing under its
 * own node and its descendants, never anywhere else (criterion 7),
 * and starts the run that will be reached, lazily, at the first fire
 * under its node (criterion 8).
 */

import { nodesById } from "../model/check.js";
import { nextDecisionId } from "../model/loop.js";
import { budgetStatus, nodeAndDescendants } from "../model/run.js";
import type { Decision, Node, State } from "../model/schema.js";
import { parseJournal, type FiredLine } from "./ledger.js";
import type { StateStore } from "../model/store.js";
import type { MailboxComments } from "../wake/mailboxComment.js";
import {
  parseWatchJournal,
  wakesPostedToday,
  type MailboxRegisteredLine,
} from "../watch/ledger.js";
import type { WatchSettings } from "../watch/settings.js";
import {
  activeRun,
  nextRunNumber,
  parseRunJournal,
  runWakesPostedToday,
  type RunEndedLine,
  type RunStartedLine,
  type RunWakeUnansweredLine,
} from "../model/runLedger.js";

/** The fire check and `run_read` both read this many months back
 * (P6-N010, F7, criterion 10): wide enough that a run's own
 * `run-started` line is not lost to a budget left standing across a
 * run of quiet months. */
export const RUN_JOURNAL_MONTHS = 6;

/** The start of the one decision a reached budget opens, matched the
 * same way a fire report's own prefix is (`REPORT_QUESTION_PREFIX`):
 * by text, not by a stored flag, so a second check can tell one
 * already stands. */
export const RUN_QUESTION_PREFIX = "Run: the budget on";

export const END_RUN_ANSWER = "end the run and report";
export const RAISE_BUDGET_ANSWER = "raise the pull-request budget";
export const EXTEND_DATE_ANSWER = "extend the date";
export const CLEAR_BUDGET_ANSWER = "clear the budget and let the run go on";

const MAILBOX_REF = /^([\w.-]+)\/([\w.-]+)#\d+$/;

function isoNoMillis(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** The budgeted node that governs `nodeId`: itself or the nearest
 * ancestor carrying a `budget` — at most one, since nesting under
 * another's budget is refused at write time (P6-N010, criterion 6). */
export function governingBudgetedNode(
  state: State,
  nodeId: string,
): Node | undefined {
  const byId = nodesById(state);
  let n: Node | undefined = byId.get(nodeId);
  while (n) {
    if (n.budget !== undefined) return n;
    n = n.parent === null ? undefined : byId.get(n.parent);
  }
  return undefined;
}

/** The mailbox the latest `mailbox-registered` line of all names, or
 * null when none has (P6-N010, "The wake": not keyed by a session, a
 * run belonging to none in particular). */
function latestMailbox(lines: readonly MailboxRegisteredLine[]): string | null {
  let latest: MailboxRegisteredLine | undefined;
  for (const line of lines) {
    if (latest === undefined || line.ts > latest.ts) latest = line;
  }
  return latest?.mailbox ?? null;
}

function runQuestion(
  node: Node,
  figures: { pullRequests: number; untilPassed: boolean },
): string {
  const budget = node.budget!;
  const prs = `${figures.pullRequests} of ${budget.pullRequests ?? "no"} pull request(s)`;
  const until = `until ${budget.until ?? "no date"} ${figures.untilPassed ? "passed" : "not passed"}`;
  return `${RUN_QUESTION_PREFIX} ${node.id} is reached (${prs}; ${until}). Nothing further has fired under it.`;
}

/** The node's latest `run-ended` line, or undefined when it has none. */
function latestEndedFor(
  runEnded: readonly RunEndedLine[],
  nodeId: string,
): RunEndedLine | undefined {
  return runEnded
    .filter((e) => e.node === nodeId)
    .reduce<RunEndedLine | undefined>(
      (latest, e) => (latest === undefined || e.ts > latest.ts ? e : latest),
      undefined,
    );
}

/** The latest time, after `sinceTs`, that the owner closed the one
 * decision on `nodeId` with an answer other than ending the run: the
 * durable, not journal-bound, proof that a further run was
 * authorized (P6-N010, criterion 11). */
function latestRunRaisedAfter(
  state: State,
  nodeId: string,
  sinceTs: string,
): string | undefined {
  return state.decisions
    .filter(
      (d) =>
        d.node === nodeId &&
        d.question.startsWith(RUN_QUESTION_PREFIX) &&
        d.chosen !== null &&
        d.chosen !== END_RUN_ANSWER &&
        d.decided !== null &&
        d.decided > sinceTs,
    )
    .reduce<string | undefined>(
      (latest, d) =>
        latest === undefined || d.decided! > latest ? d.decided! : latest,
      undefined,
    );
}

/** Whether a task opened under `nodeId` or a descendant after `sinceTs`
 * — proof, once a further run was authorized, that it then fired. */
function taskOpenedAfter(
  state: State,
  nodeId: string,
  sinceTs: string,
): boolean {
  const scope = nodeAndDescendants(state, nodeId);
  return state.tasks.some(
    (t) => scope.has(t.node) && t.opened !== null && t.opened > sinceTs,
  );
}

/** The earliest `fired` line at or after `sinceTs` for `nodeId` or a
 * descendant (P6-N018, criterion 2): the floor a run counts pull
 * requests from when its own `run-started` line is unreadable, closer
 * to the run's true start than `sinceTs` itself — a fire cannot
 * predate the run it belongs to. Undefined when the journal holds no
 * such record; the caller then falls back to `sinceTs`. */
function earliestFiredAtOrAfter(
  state: State,
  fired: readonly FiredLine[],
  nodeId: string,
  sinceTs: string,
): string | undefined {
  const scope = nodeAndDescendants(state, nodeId);
  return fired
    .filter((f) => scope.has(f.node) && f.ts >= sinceTs)
    .reduce<string | undefined>(
      (earliest, f) =>
        earliest === undefined || f.ts < earliest ? f.ts : earliest,
      undefined,
    );
}

/** The run to check `node`'s budget against: `ts` is written as a new
 * `run-ended` line's `startedAt`; `floorTs` is a real timestamp, the
 * floor `budgetStatus` counts pull requests since, present only when
 * the caller must still compute that count; `alreadyEnded` means a
 * `run-ended` line already stands for it, so the caller must not end
 * it again, or recompute whether it is still reached — the one
 * decision that line opened, answered or not, is what the stop now
 * rests on (criterion 1), not a count that an unreadable start could
 * read as zero. Undefined when nothing is outstanding under the
 * node's budget.
 *
 * Three cases, in order (P6-N010, F7; criteria 7 and 10; P6-N018,
 * criteria 1 and 2):
 * 1. A readable active run: unchanged from before this fix.
 * 2. No active run, but its last `run-ended` line's stop has not been
 *    raised since: the node stays stopped under that same run, full
 *    stop, with no `floorTs` to recompute against — the bug this node
 *    fixes was exactly that recompute, which an unreadable
 *    `startedAt` could read as zero pull requests since the end's own
 *    timestamp, lapsing the stop while the decision it opened was
 *    still open.
 * 3. Raised since, and a task has opened under the node since — proof
 *    a further run fired — but that run's own `run-started` line is
 *    itself already outside the journal window: answered unreadable,
 *    `ts: null`, its pull requests counted from the earliest `fired`
 *    line at or after the raise, or from the raise itself when the
 *    journal holds none (criterion 2).
 */
function resolveRun(
  state: State,
  runStarted: readonly RunStartedLine[],
  runEnded: readonly RunEndedLine[],
  fired: readonly FiredLine[],
  nodeId: string,
):
  | {
      ts: string | null;
      floorTs: string | undefined;
      number: number;
      alreadyEnded: boolean;
    }
  | undefined {
  const active = activeRun(runStarted, runEnded, nodeId);
  if (active !== undefined) {
    return {
      ts: active.ts,
      floorTs: active.ts,
      number: active.number,
      alreadyEnded: false,
    };
  }
  const lastEnded = latestEndedFor(runEnded, nodeId);
  if (lastEnded === undefined) return undefined;
  const raisedAt = latestRunRaisedAfter(state, nodeId, lastEnded.ts);
  if (raisedAt === undefined) {
    return {
      ts: lastEnded.startedAt,
      floorTs: undefined,
      number: lastEnded.number,
      alreadyEnded: true,
    };
  }
  if (!taskOpenedAfter(state, nodeId, raisedAt)) return undefined;
  return {
    ts: null,
    floorTs: earliestFiredAtOrAfter(state, fired, nodeId, raisedAt) ?? raisedAt,
    number: lastEnded.number + 1,
    alreadyEnded: false,
  };
}

function hasOpenRunDecision(state: State, nodeId: string): boolean {
  return state.decisions.some(
    (d) =>
      d.node === nodeId &&
      d.chosen === null &&
      d.question.startsWith(RUN_QUESTION_PREFIX),
  );
}

async function openRunDecision(
  store: StateStore,
  node: Node,
  question: string,
  session: string | null,
): Promise<void> {
  await store.write(`${node.id}: run reported`, (state) => {
    if (hasOpenRunDecision(state, node.id)) {
      return {
        task: null,
        node: node.id,
        session,
        note: `${node.id}: run already reported`,
      };
    }
    const decision: Decision = {
      id: nextDecisionId(state),
      node: node.id,
      question,
      options: [
        END_RUN_ANSWER,
        RAISE_BUDGET_ANSWER,
        EXTEND_DATE_ANSWER,
        CLEAR_BUDGET_ANSWER,
      ],
      default: END_RUN_ANSWER,
      chosen: null,
      decided: null,
      rationale: "Opened by the service's fire check (P6-N010, criterion 7).",
      standing: false,
      source: null,
    };
    state.decisions.push(decision);
    return {
      task: null,
      node: node.id,
      session,
      note: `run reported on ${node.id} (${decision.id}): ${question}`,
    };
  });
}

/** Ends one node's run (criterion 8): the `run-ended` line, written
 * before the GitHub call (a crash loses a wake rather than risking a
 * second post), then the one decision, then the wake itself — one
 * comment on the latest registered mailbox, or `run-wake-unanswered`
 * naming why there was none (criterion 9). Answers the day's posted
 * count, carried into the next run this same check ends. */
async function endRun(
  store: StateStore,
  node: Node,
  run: { readonly ts: string | null; readonly number: number },
  reason: "budget" | "done",
  figures: { pullRequests: number; untilPassed: boolean },
  mailbox: string | null,
  watchSettings: WatchSettings,
  getMailboxComments:
    ((owner: string, repo: string) => MailboxComments) | undefined,
  postedToday: number,
  now: Date,
  session: string | null,
): Promise<number> {
  const ts = isoNoMillis(now);
  await store.appendJournalLine(`${node.id}: run ended`, () =>
    JSON.stringify({
      ts,
      event: "run-ended",
      node: node.id,
      number: run.number,
      startedAt: run.ts,
      reason,
      figures,
      mailbox,
    }),
  );

  // Only a reached budget is the anomaly the one decision reports
  // (P6-N010, "The one decision"): a run ending because its node is
  // simply done needs no question for the owner.
  if (reason === "budget") {
    await openRunDecision(store, node, runQuestion(node, figures), session);
  }

  const writeUnanswered = async (
    unansweredReason: RunWakeUnansweredLine["reason"],
    detail?: string,
  ): Promise<void> => {
    await store.appendJournalLine(`${node.id}: run wake unanswered`, () =>
      JSON.stringify({
        ts: isoNoMillis(now),
        event: "run-wake-unanswered",
        node: node.id,
        number: run.number,
        reason: unansweredReason,
        ...(detail !== undefined ? { detail } : {}),
      }),
    );
  };

  if (!watchSettings.enabled) {
    await writeUnanswered("disabled");
    return postedToday;
  }
  if (mailbox === null) {
    await writeUnanswered("no-mailbox");
    return postedToday;
  }
  if (postedToday >= watchSettings.perDayCap) {
    await writeUnanswered("cap");
    return postedToday;
  }
  const m = MAILBOX_REF.exec(mailbox);
  if (m === null || getMailboxComments === undefined) {
    await writeUnanswered(
      "refused",
      m === null ? `${mailbox} is not owner/repo#number` : "no mailbox client",
    );
    return postedToday;
  }
  try {
    await getMailboxComments(m[1]!, m[2]!).post(
      mailbox,
      `${node.id} run ${run.number}`,
    );
    return postedToday + 1;
  } catch (err) {
    await writeUnanswered(
      "refused",
      err instanceof Error ? err.message : String(err),
    );
    return postedToday;
  }
}

export interface BudgetRunOptions {
  readonly watchSettings: WatchSettings;
  readonly getMailboxComments?: (
    owner: string,
    repo: string,
  ) => MailboxComments;
  readonly now: Date;
  readonly session: string | null;
}

export interface BudgetRunResult {
  /** Node identifiers `decideFires` must fire nothing under this
   * round: every reached budgeted node and its descendants. */
  readonly stoppedUnder: ReadonlySet<string>;
  /** Every `run-started` line read, mutated in place by
   * `ensureRunStarted` as this same check round starts new runs, so a
   * later fire in the same round sees them. */
  readonly runStarted: RunStartedLine[];
  readonly runEnded: readonly RunEndedLine[];
}

/**
 * Runs the budget check against the store's current head (P6-N010,
 * criteria 7 to 9): ends every reached run that has not already ended,
 * opening its one decision and attempting its wake, and answers the
 * node identifiers — the reached nodes and their descendants — that
 * `decideFires` must fire nothing under this round, plus the run
 * ledger read so the caller's `ensureRunStarted` need not read it
 * again.
 */
export async function runBudgetFireCheck(
  store: StateStore,
  state: State,
  sha: string,
  options: BudgetRunOptions,
): Promise<BudgetRunResult> {
  const budgeted = state.nodes.filter((n) => n.budget !== undefined);
  const stopped = new Set<string>();
  // No budgeted node anywhere in the plan: nothing to read, the
  // ordinary case for most projects and most writes (no six-month
  // journal read, no extra GitHub call, for a check that would answer
  // the empty set regardless).
  if (budgeted.length === 0) {
    return { stoppedUnder: stopped, runStarted: [], runEnded: [] };
  }

  const journalText = await store.readJournalMonths(sha, RUN_JOURNAL_MONTHS);
  const parsed = parseRunJournal(journalText);
  const runStarted: RunStartedLine[] = [...parsed.runStarted];
  const { runEnded, runWakeUnanswered } = parsed;
  const { fired } = parseJournal(journalText);

  const { mailboxRegistered } = parseWatchJournal(journalText);
  const mailbox = latestMailbox(mailboxRegistered);

  let postedToday =
    wakesPostedToday(parseWatchJournal(journalText), options.now) +
    runWakesPostedToday(runEnded, runWakeUnanswered, options.now);

  for (const node of budgeted) {
    const run = resolveRun(state, runStarted, runEnded, fired, node.id);
    if (run === undefined) continue;
    if (run.alreadyEnded) {
      // The stop rests on the one decision this run already opened,
      // answered or not: no count to recompute (P6-N018, criterion 1).
      for (const id of nodeAndDescendants(state, node.id)) stopped.add(id);
      continue;
    }
    const status = budgetStatus(state, node, run.floorTs!, options.now);
    if (!status.reached) continue;
    for (const id of nodeAndDescendants(state, node.id)) stopped.add(id);
    postedToday = await endRun(
      store,
      node,
      run,
      "budget",
      status.figures,
      mailbox,
      options.watchSettings,
      options.getMailboxComments,
      postedToday,
      options.now,
      options.session,
    );
  }
  return { stoppedUnder: stopped, runStarted, runEnded };
}

/**
 * Ensures a run has started for the budgeted node (if any) that
 * governs `nodeId`, before the first fire under it (criterion 8): a
 * node under no budget, or one whose run is already active, is a
 * no-op. Mutates `runStarted` in place so later calls in the same
 * check round see the run this one just started.
 */
export async function ensureRunStarted(
  store: StateStore,
  state: State,
  nodeId: string,
  runStarted: RunStartedLine[],
  runEnded: readonly RunEndedLine[],
  now: Date,
): Promise<void> {
  const governing = governingBudgetedNode(state, nodeId);
  if (governing === undefined) return;
  if (activeRun(runStarted, runEnded, governing.id) !== undefined) return;
  const number = nextRunNumber(runStarted, governing.id);
  const line: RunStartedLine = {
    ts: isoNoMillis(now),
    node: governing.id,
    number,
    budget: {
      pullRequests: governing.budget?.pullRequests ?? null,
      until: governing.budget?.until ?? null,
    },
  };
  await store.appendJournalLine(`${governing.id}: run ${number} started`, () =>
    JSON.stringify({ event: "run-started", ...line }),
  );
  runStarted.push(line);
}

export interface RunDoneCheckOptions {
  readonly watchSettings: WatchSettings;
  readonly getMailboxComments?: (
    owner: string,
    repo: string,
  ) => MailboxComments;
  readonly now: Date;
  readonly session: string | null;
}

/**
 * Ends a budgeted node's own run when the node itself just reached
 * `done` (P6-N010, criterion 8's second end): called with the state
 * just before and just after a committing write, the same shape
 * `src/stateTools.ts`'s own watch-check diff uses. A no-op for a node
 * under no budget, one whose run already ended, or one that was not
 * newly done by this write.
 */
export async function runDoneEndCheck(
  store: StateStore,
  sha: string,
  before: State,
  after: State,
  options: RunDoneCheckOptions,
): Promise<void> {
  const beforeById = new Map(before.nodes.map((n) => [n.id, n]));
  const newlyDone = after.nodes.filter(
    (n) =>
      n.budget !== undefined &&
      n.stage === "done" &&
      beforeById.get(n.id)?.stage !== "done",
  );
  if (newlyDone.length === 0) return;

  const journalText = await store.readJournalMonths(sha, RUN_JOURNAL_MONTHS);
  const parsed = parseRunJournal(journalText);
  const { fired } = parseJournal(journalText);
  const { mailboxRegistered } = parseWatchJournal(journalText);
  const mailbox = latestMailbox(mailboxRegistered);
  let postedToday =
    wakesPostedToday(parseWatchJournal(journalText), options.now) +
    runWakesPostedToday(parsed.runEnded, parsed.runWakeUnanswered, options.now);

  for (const node of newlyDone) {
    const run = resolveRun(
      after,
      parsed.runStarted,
      parsed.runEnded,
      fired,
      node.id,
    );
    if (run === undefined || run.alreadyEnded) continue;
    const status = budgetStatus(after, node, run.floorTs!, options.now);
    postedToday = await endRun(
      store,
      node,
      run,
      "done",
      status.figures,
      mailbox,
      options.watchSettings,
      options.getMailboxComments,
      postedToday,
      options.now,
      options.session,
    );
  }
}
