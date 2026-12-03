/**
 * The watch check (P5-N043): the I/O glue around `src/watch/decide.ts`,
 * mirroring `src/fire/run.ts`'s own split. Called after every write a
 * session's tool call commits (`src/stateTools.ts`), with the diff
 * between the state just before and just after it — never on a timer
 * or a poll (specification criterion 4: "the first four are
 * evaluated in the write path"). Writes the `watch-fired` line
 * *before* the GitHub call (criterion 5), so a crash between the two
 * loses a wake rather than risking a second post for the same fire.
 *
 * A failure anywhere here is swallowed by the caller
 * (`src/stateTools.ts`'s `checkFire`-style wrapper), not by this
 * module: the triggering write already committed, so a watch check
 * that fails leaves the plan correct and only the wake unstarted.
 */

import type { StateStore } from "../model/store.js";
import type { CommitReader } from "../planRegister/registerFetcher.js";
import { GithubFetchError } from "../planRegister/registerFetcher.js";
import { lastStateWriteTimestamps } from "../fire/ledger.js";
import type { MailboxComments } from "../wake/mailboxComment.js";
import {
  MailboxCommentError,
  NotAMailboxError,
} from "../wake/mailboxComment.js";
import {
  expiredUnansweredFires,
  liveWatches,
  parseWatchJournal,
  wakesPostedToday,
  type ParsedWatchJournal,
} from "./ledger.js";
import {
  parseRunJournal,
  runWakesPostedToday,
  type RunEndedLine,
  type RunWakeUnansweredLine,
} from "../model/runLedger.js";
import {
  pullRequestWatchesToFire,
  quietWatchesToFire,
  watchesToFire,
  type WatchFireMatch,
  type WriteDiff,
} from "./decide.js";
import { parseWatchSettings, type WatchSettings } from "./settings.js";

const SETTINGS_PATH = "orchestration/orchestrator.json";
const MAILBOX_REF = /^([\w.-]+)\/([\w.-]+)#\d+$/;

export interface WatchRuntime {
  /** Reads `orchestration/orchestrator.json` from the project's own,
   * coordinating repository. */
  readonly settingsReader: CommitReader;
  /** The mailbox comment client for one repository (P5-N043,
   * criterion 1): keyed by the mailbox's own repository, never the
   * project's. */
  readonly getMailboxComments: (owner: string, repo: string) => MailboxComments;
  readonly now: () => Date;
}

async function readSettingsAt(
  reader: CommitReader,
  sha: string,
): Promise<WatchSettings> {
  try {
    const text = await reader.readFileAtSha(sha, SETTINGS_PATH);
    return parseWatchSettings(text);
  } catch (err) {
    if (err instanceof GithubFetchError && err.status === 404) {
      return parseWatchSettings(null);
    }
    throw err;
  }
}

function isoNoMillis(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

function describeMailboxError(err: unknown): string {
  if (err instanceof NotAMailboxError) return err.message;
  if (err instanceof MailboxCommentError) {
    return `${err.message} (HTTP ${err.status}): ${err.body}`;
  }
  if (err instanceof Error) return err.message;
  return String(err);
}

/**
 * Fires one matched watch: writes `watch-fired` before any GitHub
 * call, then either skips the post (the day's cap already spent) or
 * posts the wake comment — the watch's identifier and nothing else
 * (criterion 6) — recording `watch-unanswered` for a skipped or a
 * refused post (criterion 5). Answers the day's new posted count.
 */
async function fireOne(
  store: StateStore,
  runtime: WatchRuntime,
  match: WatchFireMatch,
  postedToday: number,
  perDayCap: number,
  now: Date,
): Promise<number> {
  const { watch, cause } = match;
  const firedTs = isoNoMillis(now);
  await store.appendJournalLine(`${watch.id}: watch fired`, () =>
    JSON.stringify({
      ts: firedTs,
      event: "watch-fired",
      id: watch.id,
      node: watch.node,
      mailbox: watch.mailbox,
      cause,
    }),
  );

  if (postedToday >= perDayCap) {
    await store.appendJournalLine(`${watch.id}: unanswered, cap`, () =>
      JSON.stringify({
        ts: isoNoMillis(now),
        event: "watch-unanswered",
        id: watch.id,
        reason: "cap",
      }),
    );
    return postedToday;
  }

  const m = MAILBOX_REF.exec(watch.mailbox);
  if (m === null) {
    await store.appendJournalLine(`${watch.id}: unanswered, refused`, () =>
      JSON.stringify({
        ts: isoNoMillis(now),
        event: "watch-unanswered",
        id: watch.id,
        reason: "refused",
        detail: `${watch.mailbox} is not owner/repo#number`,
      }),
    );
    return postedToday;
  }
  try {
    await runtime
      .getMailboxComments(m[1]!, m[2]!)
      .post(watch.mailbox, watch.id);
    return postedToday + 1;
  } catch (err) {
    await store.appendJournalLine(`${watch.id}: unanswered, refused`, () =>
      JSON.stringify({
        ts: isoNoMillis(now),
        event: "watch-unanswered",
        id: watch.id,
        reason: "refused",
        detail: describeMailboxError(err),
      }),
    );
    return postedToday;
  }
}

async function fireAll(
  store: StateStore,
  runtime: WatchRuntime,
  settings: WatchSettings,
  parsed: ParsedWatchJournal,
  matches: readonly WatchFireMatch[],
  now: Date,
  runEnded: readonly RunEndedLine[] = [],
  runWakeUnanswered: readonly RunWakeUnansweredLine[] = [],
): Promise<void> {
  // The run's own wake shares this cap (P6-N010, F8): counted here too,
  // so an ordinary watch fired right after one still respects it.
  let postedToday =
    wakesPostedToday(parsed, now) +
    runWakesPostedToday(runEnded, runWakeUnanswered, now);
  for (const match of matches) {
    postedToday = await fireOne(
      store,
      runtime,
      match,
      postedToday,
      settings.perDayCap,
      now,
    );
  }
}

/** Reads the watch tier's journal state at the store's current head.
 * Shared by the diff-based check below and by the pull-request hooks
 * (`src/stateTools.ts`, `src/fire/run.ts`'s merge watch close). */
export async function readWatchState(
  store: StateStore,
  runtime: WatchRuntime,
): Promise<{
  settings: WatchSettings;
  parsed: ParsedWatchJournal;
  runEnded: readonly RunEndedLine[];
  runWakeUnanswered: readonly RunWakeUnansweredLine[];
  now: Date;
} | null> {
  const read = await store.read();
  if (read.state === null) return null;
  const settings = await readSettingsAt(runtime.settingsReader, read.sha);
  if (!settings.enabled) return null;
  const journalText = await store.readJournalAt(read.sha);
  // Read from the same two-month text as the watch-tier lines: only
  // today's count matters for the shared cap, always well inside it.
  const { runEnded, runWakeUnanswered } = parseRunJournal(journalText);
  return {
    settings,
    parsed: parseWatchJournal(journalText),
    runEnded,
    runWakeUnanswered,
    now: runtime.now(),
  };
}

/**
 * Runs the watch check for one committing write (criteria 4 and 5):
 * matches `diff` against the live watches it touched, fires each
 * match, and sweeps for fires nothing has since answered past their
 * expiry (criterion 5's second unanswered case). A no-op while
 * `watch.enabled` is false (criterion 14).
 */
export async function runWatchCheck(
  store: StateStore,
  runtime: WatchRuntime,
  diff: WriteDiff,
): Promise<void> {
  const context = await readWatchState(store, runtime);
  if (context === null) return;
  const { settings, parsed, runEnded, runWakeUnanswered, now } = context;

  const live = liveWatches(parsed, now);
  const matches = watchesToFire(live, diff);
  await fireAll(
    store,
    runtime,
    settings,
    parsed,
    matches,
    now,
    runEnded,
    runWakeUnanswered,
  );

  for (const stale of expiredUnansweredFires(parsed, now)) {
    await store.appendJournalLine(`${stale.id}: unanswered, expired`, () =>
      JSON.stringify({
        ts: isoNoMillis(now),
        event: "watch-unanswered",
        id: stale.id,
        reason: "expired",
      }),
    );
  }
}

/**
 * Fires the `pull-request` watches of one node (specification §1,
 * "one of the node's pull requests merges, or its checks finish"):
 * called where a merge just happened (`src/stateTools.ts`) and where
 * a merge watch's check closes passed, failed or none
 * (`src/fire/run.ts`'s `runMergeWatchCheck`) — neither a state-file
 * write `runWatchCheck`'s diff would see.
 */
export async function runPullRequestWatchCheck(
  store: StateStore,
  runtime: WatchRuntime,
  nodeId: string,
  cause: string,
): Promise<void> {
  const context = await readWatchState(store, runtime);
  if (context === null) return;
  const { settings, parsed, runEnded, runWakeUnanswered, now } = context;

  const live = liveWatches(parsed, now);
  const matches = pullRequestWatchesToFire(live, nodeId, cause);
  await fireAll(
    store,
    runtime,
    settings,
    parsed,
    matches,
    now,
    runEnded,
    runWakeUnanswered,
  );
}

/**
 * Evaluates every live `quiet` watch against how long its own node
 * has gone unwritten (specification, "The five conditions"; P5-N044):
 * the one condition never matched in the write path, read instead
 * over the whole journal's `state-written` lines every time this
 * runs. Meant for the triager's hourly Schedule-triggered run, its
 * only evaluator (D335) — exposed as its own tool (`watch_check_quiet`,
 * `src/watch/tools.ts`) rather than folded into `runWatchCheck`, which
 * runs after a write this never is.
 */
export async function runQuietWatchCheck(
  store: StateStore,
  runtime: WatchRuntime,
): Promise<void> {
  const context = await readWatchState(store, runtime);
  if (context === null) return;
  const { settings, parsed, runEnded, runWakeUnanswered, now } = context;

  const read = await store.read();
  if (read.state === null) return;
  const journalText = await store.readJournalAt(read.sha);
  const lastWriteByNode = lastStateWriteTimestamps(journalText);

  const live = liveWatches(parsed, now);
  const matches = quietWatchesToFire(live, lastWriteByNode, now);
  await fireAll(
    store,
    runtime,
    settings,
    parsed,
    matches,
    now,
    runEnded,
    runWakeUnanswered,
  );
}
