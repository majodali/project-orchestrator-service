/**
 * The triager check (P5-N044): the I/O glue around `src/triager/
 * decide.ts`'s `decideTriagerFire`, mirroring `src/fire/run.ts`'s own
 * `runFireCheck`. Called once after every write a session's tool call
 * commits (`src/stateTools.ts`) — never on a timer or a poll — plus
 * the triager's own hourly Schedule trigger, which this module has no
 * part in: that fires the triager session directly (the owner's O1),
 * not through this check.
 *
 * `runTaskQuietCheck` (P2-N211) is the one exception: it never fires
 * from a write, and nothing fires it either — it is meant for the
 * already-running, hourly-fired triager session to call as its own
 * tool (`task_check_quiet`, `src/triager/tools.ts`), the quiet-task
 * condition's guaranteed, timer-based evaluator.
 *
 * A failure anywhere here is swallowed by the caller, not by this
 * module: the triggering write already committed, so a check that
 * fails leaves the plan correct and the triager merely unfired.
 */

import { changedNodesSince } from "../model/check.js";
import { closeStale, staleTasks } from "../model/loop.js";
import type { State } from "../model/schema.js";
import type { StateStore } from "../model/store.js";
import { parseTaskLivenessSettings } from "../model/taskLiveness.js";
import type { CommitReader } from "../planRegister/registerFetcher.js";
import { readSettingsText } from "../settingsFile.js";
import { FireHttpError, type FireFn } from "../fire/client.js";
import { lastStateWriteTimestampsByTask } from "../fire/ledger.js";
import { decideTriagerFire, tasksGoneQuiet, type QuietTask } from "./decide.js";
import {
  lastTaskQuietRaisedTimestamps,
  parseTriagerJournal,
} from "./ledger.js";
import {
  parseTriagerSettings,
  type TriagerEvent,
  type TriagerSettings,
} from "./settings.js";

export interface TriagerRuntime {
  /** Reads `orchestration/orchestrator.json` from the project's own,
   * coordinating repository. */
  readonly settingsReader: CommitReader;
  readonly getToken: (secretName: string) => Promise<string>;
  readonly fire: FireFn;
  readonly now: () => Date;
}

async function readSettingsAt(
  reader: CommitReader,
  sha: string,
): Promise<TriagerSettings> {
  return parseTriagerSettings(await readSettingsText(reader, sha));
}

function isoNoMillis(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

const DETAIL_BOUND = 500;

function boundedDetail(text: string): string {
  return text.length > DETAIL_BOUND ? text.slice(0, DETAIL_BOUND) : text;
}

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

/** The text the triager's own fire carries (mirrors `src/fire/
 * run.ts`'s `fireText`): the batch of events behind it, for the
 * fired session's own History label. Nothing here is read back by
 * the service or by the fired session (D121). */
function fireText(events: readonly TriagerEvent[]): string {
  return `Triager check: ${events.join(", ")}.`;
}

/**
 * Runs one triager check against the store's current head
 * (specification criterion 12). `session` is the session whose write
 * this check follows, named on the `triager-fired` line — never the
 * session a fire goes on to create.
 */
export async function runTriagerCheck(
  store: StateStore,
  runtime: TriagerRuntime,
  trigger: { session: string | null },
): Promise<void> {
  const read = await store.read();
  if (read.state === null) return;
  const state: State = read.state;

  const settings = await readSettingsAt(runtime.settingsReader, read.sha);
  const now = runtime.now();

  const journalText = await store.readJournalAt(read.sha);
  const { fired, fire429, taskQuietRaised } = parseTriagerJournal(journalText);
  const lastWriteByTask = lastStateWriteTimestampsByTask(journalText);
  const taskQuietRaisedTs = lastTaskQuietRaisedTimestamps(taskQuietRaised);

  // Criterion 4's "the plan has changed since": read back the state as
  // it stood when the highlights were written (`setHighlights` names
  // that commit `sha`, never its own resulting one, so this reads the
  // plan's content unchanged by the highlights write itself) and diff
  // it against now. The one piece of I/O `highlightsStale` needs,
  // which `src/triager/decide.ts` stays pure without (mirrors
  // `checkWatches`'s own before/after read in src/stateTools.ts).
  let planChangedSinceHighlights: boolean | undefined;
  if (state.highlights !== undefined) {
    const before = await store.readStateAt(state.highlights.sha);
    if (before.state !== null) {
      planChangedSinceHighlights =
        changedNodesSince(before.state, state).length > 0;
    }
  }

  const plan = decideTriagerFire(
    state,
    settings,
    fired,
    fire429,
    now,
    planChangedSinceHighlights,
    lastWriteByTask,
    taskQuietRaisedTs,
  );
  if (!plan.fire) {
    if (plan.reason === "no-task-configured" && settings.enabled) {
      // The ordinary case before the owner's O1: logged, never a
      // decision, the same way `src/fire/run.ts` treats its own
      // unconfigured role/repository pairs.
      console.log(
        "triager: a general event is waiting, but no scheduled task is configured (triager.trig/triager.secret)",
      );
    }
    return;
  }

  const trig = settings.task!.trig;
  const firedTs = isoNoMillis(now);

  // `task-quiet` carries its own per-task detail (criterion 2):
  // one `task-quiet-raised` line per task found quiet, before the
  // batch's own `triager-fired` line below, so a crash between the
  // two still leaves each task's own raise recorded.
  if (plan.events.includes("task-quiet")) {
    const quiet = tasksGoneQuiet(
      state,
      now,
      lastWriteByTask,
      taskQuietRaisedTs,
      settings.quietMinutes,
    );
    await recordTaskQuietRaises(store, now, quiet);
  }

  // Written before the HTTP call (criterion 2's own rule, carried
  // over from the fire tier): a crash between the two loses a fire
  // rather than risking a second one for the same batch.
  await store.appendJournalLine("triager fired", () =>
    JSON.stringify({
      ts: firedTs,
      event: "triager-fired",
      events: plan.events,
      task: trig,
      session: trigger.session,
    }),
  );

  let response: Awaited<ReturnType<typeof runtime.fire>> | undefined;
  try {
    const token = await runtime.getToken(settings.task!.secret);
    response = await runtime.fire(trig, token, fireText(plan.events));
  } catch (err) {
    if (err instanceof FireHttpError && err.status === 429) {
      const retryAfterSeconds = err.retryAfterSeconds ?? 3600;
      const retryAfter = new Date(
        now.getTime() + retryAfterSeconds * 1000,
      ).toISOString();
      await store.appendJournalLine(`triager 429 ${trig}`, () =>
        JSON.stringify({
          ts: isoNoMillis(runtime.now()),
          event: "triager-429",
          task: trig,
          retryAfter,
        }),
      );
    } else {
      const { status, detail } = describeCallFailure(err);
      await store.appendJournalLine("triager fire failed", () =>
        JSON.stringify({
          ts: firedTs,
          event: "triager-no-session",
          task: trig,
          reason: "call-failed",
          status,
          detail,
        }),
      );
    }
    return;
  }

  if (
    typeof response.claudeCodeSessionId !== "string" ||
    response.claudeCodeSessionId === ""
  ) {
    await store.appendJournalLine("triager fire answered no session", () =>
      JSON.stringify({
        ts: firedTs,
        event: "triager-no-session",
        task: trig,
        reason: "no-session-id",
        status: null,
        detail: "the endpoint answered with no session identifier",
      }),
    );
  }
}

/** One `task-quiet-raised` line per task in `quiet` (P2-N211,
 * criterion 2), shared by `runTriagerCheck`'s own write-path raise
 * above and by `runTaskQuietCheck` below. */
async function recordTaskQuietRaises(
  store: StateStore,
  now: Date,
  quiet: readonly QuietTask[],
): Promise<void> {
  const ts = isoNoMillis(now);
  for (const q of quiet) {
    await store.appendJournalLine(`${q.task}: quiet ${q.minutesQuiet}m`, () =>
      JSON.stringify({
        ts,
        event: "task-quiet-raised",
        task: q.task,
        node: q.node,
        step: q.step,
        session: q.session,
        minutesQuiet: q.minutesQuiet,
      }),
    );
  }
}

/**
 * Evaluates the quiet-task condition against how long every open
 * task has gone unwritten (P2-N211, criterion 4): the one condition
 * never guaranteed by the write path alone — nothing is written while
 * a task sits quiet, so nothing is certain to trigger
 * `runTriagerCheck` again for it. Mirrors `src/watch/run.ts`'s own
 * `runQuietWatchCheck` exactly: meant for the triager's hourly
 * Schedule-triggered session to call as its own tool
 * (`task_check_quiet`, `src/triager/tools.ts`) rather than fire a
 * second triager session for a condition it is already running to
 * triage — a no-op while the triager is off. Answers every task just
 * raised, for the calling session to act on directly.
 */
export async function runTaskQuietCheck(
  store: StateStore,
  runtime: TriagerRuntime,
): Promise<readonly QuietTask[]> {
  let read = await store.read();
  if (read.state === null) return [];
  const now = runtime.now();

  const settingsText = await readSettingsText(runtime.settingsReader, read.sha);
  const triagerSettings = parseTriagerSettings(settingsText);
  const taskLivenessSettings = parseTaskLivenessSettings(settingsText);

  let journalText = await store.readJournalAt(read.sha);
  let lastWriteByTask = lastStateWriteTimestampsByTask(journalText);

  // The deadline close (P2-N271, specification §7): the guaranteed,
  // timer-based backstop for a plan with no session calling
  // `task_next`, gated on `taskLiveness.enabled` alone — never on
  // `triager.enabled` or `triager.events`, so the two quiet paths
  // never again disagree about whether the rule itself is on (the
  // plan's own observation 4).
  if (taskLivenessSettings.enabled) {
    const due = staleTasks(
      read.state,
      now,
      lastWriteByTask,
      taskLivenessSettings,
    );
    if (due.length > 0) {
      await store.write("stale tasks closed by task_check_quiet", (state) => {
        const ids = closeStale(
          state,
          now,
          isoNoMillis(now),
          lastWriteByTask,
          taskLivenessSettings,
        );
        return {
          task: null,
          node: null,
          session: null,
          note: `task_check_quiet closed ${ids.join(", ")} as stale`,
        };
      });
      read = await store.read();
      if (read.state === null) return [];
      journalText = await store.readJournalAt(read.sha);
      lastWriteByTask = lastStateWriteTimestampsByTask(journalText);
    }
  }

  if (!triagerSettings.enabled) return [];
  if (read.state === null) return [];
  const state: State = read.state;

  const { taskQuietRaised } = parseTriagerJournal(journalText);
  const taskQuietRaisedTs = lastTaskQuietRaisedTimestamps(taskQuietRaised);

  const quiet = tasksGoneQuiet(
    state,
    now,
    lastWriteByTask,
    taskQuietRaisedTs,
    triagerSettings.quietMinutes,
  );
  await recordTaskQuietRaises(store, now, quiet);
  return quiet;
}
