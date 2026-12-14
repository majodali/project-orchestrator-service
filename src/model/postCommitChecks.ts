/**
 * The four post-commit checks — fire, watch, run-done, triager — their
 * shared dispatch, their time budget and the deferred-checks backlog
 * resume (node P2-N276, criterion 10). Built once, as closures over
 * `deps`, by `createPostCommitChecks`, so a checks run (src/checks/consumer.ts)
 * and the in-request fallback (src/stateTools.ts's `afterWrite`, and
 * `task_next`'s stale close) call exactly the same functions: a check
 * resumed later runs exactly the function a fresh write would have
 * run, and the two paths cannot drift apart.
 *
 * Moved here from `src/stateTools.ts`, where all of this lived as
 * per-request closures before this node (lines 1047-1646 of the
 * service's source at commit `9e99030`): nothing about any single
 * check's own behaviour changes in the move. `checkPullRequestWatches`,
 * `readTriagerSettingsAt` and `readMergeRuleSettingAt` stay in
 * `stateTools.ts` — other tools call them directly, and none of the
 * three is among the four checks — but `checkFire`'s own merge-watch
 * callback still needs the first of them, so it is threaded in as
 * `deps.checkPullRequestWatches`.
 *
 * `runOne` reads the state at one sha pair lazily and at most once
 * each, sharing the read between the watch and run-done checks when a
 * caller runs both for the same pair (node P2-N276, criterion 9 — the
 * watch check's 2.46 and 2.78 seconds, two reads and two parses of a
 * 2.83 MB file each, now one of each): `fire` and `triager` decide
 * from the state at head and read nothing of their own, so a getter
 * built for them is simply never called.
 */

import {
  flushPendingCheckSkips,
  recordSkippedCheck,
} from "../fire/checkSkip.js";
import { isGithubAllowanceLow } from "../planRegister/defaultFetcher.js";
import {
  runAfterMergeToolCheck,
  runFireCheck,
  runMergeWatchCheck,
  type FireCheckPreRead,
  type FireRuntime,
} from "../fire/run.js";
import { runDoneEndCheck } from "../fire/budgetRun.js";
import { parseWatchSettings } from "../watch/settings.js";
import { diffForWatches } from "../watch/decide.js";
import {
  runPullRequestWatchCheck,
  runWatchCheck,
  type WatchRuntime,
} from "../watch/run.js";
import { runTriagerCheck, type TriagerRuntime } from "../triager/run.js";
import { readSettingsText } from "../settingsFile.js";
import {
  answeredFires,
  parseJournal,
  parseTaskOpens,
  FIRED_FOR_WINDOW_HOURS,
  type FiredSessionLine,
} from "../fire/ledger.js";
import { addImprovementEntry } from "./loop.js";
import { raceWithTimeout, remainingBudgetMs } from "./checkBudget.js";
import {
  CHECK_KINDS,
  checksResumedLine,
  parseChecksLedger,
  pendingDeferredChecks,
  type CheckKind,
} from "./deferredChecks.js";
import type { State } from "./schema.js";
import { StateStore } from "./store.js";
import {
  logServiceError,
  logWriteStep,
  recordServiceError,
} from "./writeLog.js";

export interface ShaPair {
  readonly sha: string;
  readonly parentSha: string;
}

export interface CheckEntry extends ShaPair {
  readonly session: string | null;
}

interface StatePair {
  readonly before: State;
  readonly after: State;
}

/** The sha pair's state, read lazily and at most once each, shared by
 * every caller of this same getter (node P2-N276, criterion 9). `null`
 * when either commit's file does not parse — the same "nothing to
 * diff" the two checks already treated as harmless before this node. */
type StatePairGetter = () => Promise<StatePair | null>;

function lazyStatePair(
  store: () => StateStore,
  pair: ShaPair,
): StatePairGetter {
  let cached: Promise<StatePair | null> | undefined;
  return () => {
    if (!cached) {
      cached = (async () => {
        const before = await store().readStateAt(pair.parentSha);
        const after = await store().readStateAt(pair.sha);
        if (before.state === null || after.state === null) return null;
        return { before: before.state, after: after.state };
      })();
    }
    return cached;
  };
}

/** What `createPostCommitChecks` reads to build the four checks: the
 * same seams `src/stateTools.ts`'s own per-request closures read
 * before this node, so a test that exercised one through the MCP
 * tools exercises the same code through this factory now. */
export interface PostCommitChecksDeps {
  store: () => StateStore;
  now: () => Date;
  /** Lazy, and may throw (a misconfigured deployment, no project
   * resolved): caught by each check itself, logged only, never
   * journalled, the same reading every check already gave this
   * (node P2-N266, criterion 1). */
  fireRuntime: () => FireRuntime | undefined;
  watchRuntime: () => WatchRuntime | undefined;
  triagerRuntime: () => TriagerRuntime | undefined;
  /** `checkPullRequestWatches`, which stays in `src/stateTools.ts`
   * (other tools call it directly): `checkFire`'s own merge-watch
   * callback still needs it. */
  checkPullRequestWatches: (nodeId: string, cause: string) => Promise<void>;
  /** The caller's own remaining time (P2-N171, criterion 1): absent
   * outside Lambda, and in every existing test — no deadline, the
   * checks run exactly as they always have. */
  getRemainingTimeMs?: () => number;
  /** Left free, after the checks' own budget, to build and send the
   * caller's own answer (node P2-N276, criterion §4): the request
   * path passes `CHECK_TIME_MARGIN_MS` (5000, unchanged — it still
   * has a `checks-deferred` line to write on the way out); a checks
   * run passes `CHECKS_RUN_MARGIN_MS` (node P2-N289, criterion 17:
   * raised from 2000 to cover one commit at its measured worst, since
   * a run *can* still make one of its own at the end now — the
   * backlog's batched resumed-line commit, or the fifth receive's own
   * pair). */
  marginMs: number;
}

export interface PostCommitChecks {
  /** Runs every `CHECK_KINDS` member for one write's own sha pair,
   * in order, deferring whatever runs out of budget (or fails) and
   * everything after it: today's loop `afterWrite` ran inline.
   * Answers the kinds that did not finish. */
  runFor: (entry: CheckEntry) => Promise<CheckKind[]>;
  /** Resumes whatever an earlier write's checks could not finish, the
   * pending `checks-deferred` backlog, oldest first: today's
   * `resumeDeferredChecks`. Spends at most half this call's own
   * remaining budget on the backlog, leaving the rest for the write's
   * own sha (node P2-N289, criterion 8), and skips the drain
   * altogether below `LOW_ALLOWANCE_SHARE` (criterion 9), journalling
   * the skip the same way the fire and triager checks already do.
   * Every resumed entry's line is one commit for the whole call
   * (criterion 6), budgeted like a check itself (criterion 17):
   * answers `false`, with nothing committed, when less than the
   * caller's own margin is left once the backlog is run — the caller
   * (`src/checks/consumer.ts`) then reports its own batch item
   * failure rather than risking being killed mid-commit. Nothing
   * throws; a failure to even read the journal, or to append the
   * resumed line, is logged and left for the next call to try again. */
  resumePending: () => Promise<boolean>;
  /** Runs `kinds` for `entry`, in order, with no budget at all and no
   * `checks-deferred` line: `task_next`'s stale close's own direct
   * calls, the one caller that was never bounded by `checkBudget.ts`
   * (specification §3) — kept exactly that way for its own in-request
   * fallback (no queue configured, or a failed send). */
  runNow: (kinds: readonly CheckKind[], entry: CheckEntry) => Promise<void>;
}

/** Builds `checkPullRequestWatches` (P5-N033, "the node reaches... its
 * pull requests merge"): fires the `pull-request` watches of a node
 * whose pull request just merged, called right after
 * `appendMergeWatchLines`. Shared, not duplicated, between
 * `src/stateTools.ts` — which still calls it directly after a merge,
 * and still passes it into `createPostCommitChecks` below as
 * `checkFire`'s own merge-watch callback — and a checks run
 * (`src/checks/default.ts`), which has no `stateTools.ts` instance of
 * its own to borrow one from. */
export function makeCheckPullRequestWatches(
  store: () => StateStore,
  watchRuntime: () => WatchRuntime | undefined,
): (nodeId: string, cause: string) => Promise<void> {
  return async (nodeId, cause) => {
    let runtime: WatchRuntime | undefined;
    try {
      runtime = watchRuntime();
    } catch (err) {
      logServiceError("pull-request-watch-check-runtime", err, {
        node: nodeId,
      });
      return;
    }
    if (!runtime) return;
    try {
      await runPullRequestWatchCheck(store(), runtime, nodeId, cause);
    } catch (err) {
      await recordServiceError(
        (message, buildLine) => store().appendJournalLine(message, buildLine),
        "pull-request-watch-check",
        err,
        { node: nodeId },
      );
    }
  };
}

export function createPostCommitChecks(
  deps: PostCommitChecksDeps,
): PostCommitChecks {
  const { store, now } = deps;

  /** Runs the watch check for one committing write (P5-N043, criteria
   * 4 and 5): diffs the state just before and just after it. Answers
   * `false` on a caught failure (P2-N171, criterion 2): the one pair
   * this diffs is lost unless something retries it, so the caller
   * defers it the same way it defers running out of time. */
  const checkWatches = async (
    pair: ShaPair,
    getPair: StatePairGetter,
  ): Promise<boolean> => {
    let runtime: WatchRuntime | undefined;
    try {
      runtime = deps.watchRuntime();
    } catch (err) {
      logServiceError("watch-check-runtime", err, { sha: pair.sha });
      return true;
    }
    if (!runtime) return true;
    try {
      const states = await getPair();
      if (states === null) return true;
      const diff = diffForWatches(states.before, states.after);
      await runWatchCheck(store(), runtime, diff);
      return true;
    } catch (err) {
      await recordServiceError(
        (message, buildLine) => store().appendJournalLine(message, buildLine),
        "watch-check",
        err,
        { sha: pair.sha },
      );
      return false;
    }
  };

  /** Ends a budgeted node's own run when the write just finished it
   * (P6-N010, criterion 8's "done" end): the same before/after diff
   * `checkWatches` reads. Answers `false` on a caught failure, for
   * the same reason `checkWatches` does. */
  const checkRunDone = async (
    pair: ShaPair,
    getPair: StatePairGetter,
    session?: string,
  ): Promise<boolean> => {
    let runtime: FireRuntime | undefined;
    try {
      runtime = deps.fireRuntime();
    } catch (err) {
      logServiceError("run-done-check-runtime", err, { sha: pair.sha });
      return true;
    }
    if (!runtime) return true;
    try {
      const states = await getPair();
      if (states === null) return true;
      if (!states.after.nodes.some((n) => n.budget !== undefined)) return true;
      const settingsText = await readSettingsText(
        runtime.settingsReader,
        pair.sha,
      );
      await runDoneEndCheck(store(), pair.sha, states.before, states.after, {
        watchSettings: parseWatchSettings(settingsText),
        getMailboxComments: runtime.getMailboxComments,
        now: now(),
        session: session ?? null,
      });
      return true;
    } catch (err) {
      await recordServiceError(
        (message, buildLine) => store().appendJournalLine(message, buildLine),
        "run-done-check",
        err,
        { sha: pair.sha },
      );
      return false;
    }
  };

  /** One of the service's own symptoms (P5-N113, criterion 6): a fire
   * whose session answered with an identifier but went on to open no
   * task at all. Never lets a failure here turn a successful write
   * into a tool error, the same guarantee every other post-commit
   * check gives. */
  const recordBareFireSymptoms = async (
    preRead: FireCheckPreRead | null,
  ): Promise<void> => {
    if (preRead === null || preRead.journalText === null) return;
    try {
      const journalText = preRead.journalText;
      const { firedSession } = parseJournal(journalText);
      const taskOpens = parseTaskOpens(journalText);
      const answered = answeredFires(firedSession, taskOpens);
      const cutoff = new Date(
        now().getTime() - FIRED_FOR_WINDOW_HOURS * 3600_000,
      ).toISOString();
      const bareFireText = (fs: FiredSessionLine): string =>
        `Bare fire: ${fs.node} ${fs.step} fired ${fs.ts} (task ${fs.task}) started a session that opened no task.`;
      const unrecorded = firedSession.filter(
        (fs) =>
          fs.ts <= cutoff &&
          !answered.has(`${fs.ts}|${fs.node}|${fs.step}|${fs.task}`) &&
          !journalText.includes(bareFireText(fs)),
      );
      for (const fs of unrecorded) {
        await store().write(
          `bare fire symptom recorded (${fs.node} ${fs.step})`,
          (state) =>
            addImprovementEntry(
              state,
              {
                place: { node: fs.node },
                text: bareFireText(fs),
                source: "service",
                session: "service",
              },
              timestamp(now),
            ).event,
        );
      }
    } catch (err) {
      await recordServiceError(
        (message, buildLine) => store().appendJournalLine(message, buildLine),
        "bare-fire-symptom-recording",
        err,
      );
    }
  };

  /** Runs the fire check after a write just committed (P2-N048, design
   * 1: after a write, and at no other time). Never lets a fire-check
   * failure turn a successful write into a tool error. Answers `false`
   * on a caught failure (P2-N171, criterion 2). */
  const checkFire = async (session?: string): Promise<boolean> => {
    let runtime: FireRuntime | undefined;
    try {
      runtime = deps.fireRuntime();
    } catch (err) {
      logServiceError("fire-check-runtime", err);
      return true;
    }
    if (!runtime) return true;
    if (isGithubAllowanceLow()) {
      recordSkippedCheck("fire", "github-rate-limit-low", runtime.now());
      return true;
    }
    await flushPendingCheckSkips(store());
    let ok = true;
    let preRead: FireCheckPreRead | null = null;
    try {
      preRead = await runFireCheck(store(), runtime, {
        session: session ?? null,
      });
    } catch (err) {
      await recordServiceError(
        (message, buildLine) => store().appendJournalLine(message, buildLine),
        "fire-check",
        err,
      );
      ok = false;
    }
    // The merge watch (P2-N080): run at this same place, never behind
    // the fire settings' `enabled`. `checkPullRequestWatches` stays in
    // `src/stateTools.ts` — this is `deps`'s own callback into it.
    try {
      await runMergeWatchCheck(
        store(),
        runtime,
        { session: session ?? null },
        (node, outcome) =>
          deps.checkPullRequestWatches(node, `checks finished ${outcome}`),
        preRead ?? undefined,
      );
    } catch (err) {
      await recordServiceError(
        (message, buildLine) => store().appendJournalLine(message, buildLine),
        "merge-watch-check",
        err,
      );
      ok = false;
    }
    try {
      await runAfterMergeToolCheck(
        store(),
        runtime,
        { session: session ?? null },
        preRead ?? undefined,
      );
    } catch (err) {
      await recordServiceError(
        (message, buildLine) => store().appendJournalLine(message, buildLine),
        "after-merge-tool-check",
        err,
      );
      ok = false;
    }
    await recordBareFireSymptoms(preRead);
    return ok;
  };

  /** Runs the triager check after a write just committed (P5-N044,
   * specification criterion 12). Answers `false` on a caught failure,
   * for the same reason `checkFire` does. */
  const checkTriager = async (session?: string): Promise<boolean> => {
    let runtime: TriagerRuntime | undefined;
    try {
      runtime = deps.triagerRuntime();
    } catch (err) {
      logServiceError("triager-check-runtime", err);
      return true;
    }
    if (!runtime) return true;
    if (isGithubAllowanceLow()) {
      recordSkippedCheck("triager", "github-rate-limit-low", runtime.now());
      return true;
    }
    await flushPendingCheckSkips(store());
    try {
      await runTriagerCheck(store(), runtime, { session: session ?? null });
      return true;
    } catch (err) {
      await recordServiceError(
        (message, buildLine) => store().appendJournalLine(message, buildLine),
        "triager-check",
        err,
      );
      return false;
    }
  };

  const runOne = (
    kind: CheckKind,
    entry: CheckEntry,
    getPair: StatePairGetter,
  ): Promise<boolean> => {
    switch (kind) {
      case "fire":
        return checkFire(entry.session ?? undefined);
      case "triager":
        return checkTriager(entry.session ?? undefined);
      case "watch":
        return checkWatches(entry, getPair);
      case "run-done":
        return checkRunDone(entry, getPair, entry.session ?? undefined);
    }
  };

  /** The checks' own remaining time (P2-N171, criterion 1).
   * `Infinity` with no Lambda context behind the call. */
  const checkBudgetMs = (): number =>
    remainingBudgetMs(
      deps.getRemainingTimeMs ?? (() => Number.POSITIVE_INFINITY),
      deps.marginMs,
    );

  const runOrDefer = async (
    kind: CheckKind,
    entry: CheckEntry,
    getPair: StatePairGetter,
  ): Promise<boolean> => {
    const budget = checkBudgetMs();
    if (budget <= 0) {
      logWriteStep(`check:${kind}`, 0, { sha: entry.sha, deferred: true });
      return false;
    }
    const startedAt = Date.now();
    const finished = Number.isFinite(budget)
      ? await raceWithTimeout(() => runOne(kind, entry, getPair), budget)
      : await runOne(kind, entry, getPair);
    logWriteStep(`check:${kind}`, Date.now() - startedAt, {
      sha: entry.sha,
      deferred: !finished,
    });
    return finished;
  };

  const runFor = async (entry: CheckEntry): Promise<CheckKind[]> => {
    const getPair = lazyStatePair(store, entry);
    const deferredKinds: CheckKind[] = [];
    let deferring = false;
    for (const kind of CHECK_KINDS) {
      if (deferring) {
        deferredKinds.push(kind);
        continue;
      }
      if (!(await runOrDefer(kind, entry, getPair))) {
        deferring = true;
        deferredKinds.push(kind);
      }
    }
    return deferredKinds;
  };

  const resumePending = async (): Promise<boolean> => {
    if (isGithubAllowanceLow()) {
      recordSkippedCheck("backlog-drain", "github-rate-limit-low", now());
      return true;
    }
    let journalText: string;
    try {
      const headSha = await store().headSha();
      journalText = await store().readJournalAt(headSha);
    } catch (err) {
      await recordServiceError(
        (message, buildLine) => store().appendJournalLine(message, buildLine),
        "resume-deferred-checks",
        err,
      );
      return true;
    }
    const { deferred, resumed } = parseChecksLedger(journalText);
    const pending = pendingDeferredChecks(deferred, resumed);
    if (pending.length === 0) return true;

    // At most half this call's own remaining budget on the backlog
    // (node P2-N289, criterion 8): the rest stays for the write's own
    // sha, which `runFor` still always runs after this. Read from
    // `checkBudgetMs()` itself, not the wall clock, so this holds
    // whether `getRemainingTimeMs` reflects a real Lambda deadline or
    // a test's own fixed or stepped answers.
    const initialBudget = checkBudgetMs();
    const backlogFloor = Number.isFinite(initialBudget)
      ? initialBudget / 2
      : Number.NEGATIVE_INFINITY;

    const resolvedEntries: Array<{
      sha: string;
      parentSha: string;
      checks: CheckKind[];
    }> = [];
    let ranOutOfBudget = false;
    for (const entry of pending) {
      if (checkBudgetMs() <= backlogFloor) {
        break;
      }
      const getPair = lazyStatePair(store, entry);
      const resolvedNow: CheckKind[] = [];
      for (const kind of entry.checks) {
        if (await runOrDefer(kind, entry, getPair)) {
          resolvedNow.push(kind);
        } else {
          ranOutOfBudget = true;
          break;
        }
      }
      if (resolvedNow.length > 0) {
        resolvedEntries.push({
          sha: entry.sha,
          parentSha: entry.parentSha,
          checks: resolvedNow,
        });
      }
      if (ranOutOfBudget) break;
    }

    if (resolvedEntries.length === 0) return true;

    // Budgeted like a check itself (criterion 17): `checkBudgetMs()`
    // is already the caller's own remaining time less its margin
    // (`remainingBudgetMs`), floored at zero, so "less than the
    // margin left" is exactly `checkBudgetMs() <= 0` — nothing is
    // committed, the resumed lines stay unrecorded (the next drain's
    // own `pendingDeferredChecks` still finds their entries pending,
    // since nothing here marks them resumed), and the caller reports
    // its own batch item failure instead of risking a kill mid-commit.
    if (checkBudgetMs() <= 0) return false;

    try {
      await store().appendJournalLines(
        `checks resumed: ${resolvedEntries.length} entr${resolvedEntries.length === 1 ? "y" : "ies"}`,
        () =>
          resolvedEntries.map((e) =>
            checksResumedLine({
              ts: timestamp(now),
              sha: e.sha,
              parentSha: e.parentSha,
              checks: e.checks,
            }),
          ),
      );
    } catch (err) {
      await recordServiceError(
        (message, buildLine) => store().appendJournalLine(message, buildLine),
        "checks-resumed-append",
        err,
      );
    }
    return true;
  };

  const runNow = async (
    kinds: readonly CheckKind[],
    entry: CheckEntry,
  ): Promise<void> => {
    const getPair = lazyStatePair(store, entry);
    for (const kind of kinds) {
      await runOne(kind, entry, getPair);
    }
  };

  return { runFor, resumePending, runNow };
}

function timestamp(now: () => Date): string {
  return now()
    .toISOString()
    .replace(/\.\d{3}Z$/, "Z");
}
