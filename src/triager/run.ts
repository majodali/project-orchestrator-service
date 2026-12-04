/**
 * The triager check (P5-N044): the I/O glue around `src/triager/
 * decide.ts`'s `decideTriagerFire`, mirroring `src/fire/run.ts`'s own
 * `runFireCheck`. Called once after every write a session's tool call
 * commits (`src/stateTools.ts`) — never on a timer or a poll — plus
 * the triager's own hourly Schedule trigger, which this module has no
 * part in: that fires the triager session directly (the owner's O1),
 * not through this check.
 *
 * A failure anywhere here is swallowed by the caller, not by this
 * module: the triggering write already committed, so a check that
 * fails leaves the plan correct and the triager merely unfired.
 */

import { changedNodesSince } from "../model/check.js";
import type { State } from "../model/schema.js";
import type { StateStore } from "../model/store.js";
import type { CommitReader } from "../planRegister/registerFetcher.js";
import { GithubFetchError } from "../planRegister/registerFetcher.js";
import { FireHttpError, type FireFn } from "../fire/client.js";
import { decideTriagerFire } from "./decide.js";
import { parseTriagerJournal } from "./ledger.js";
import {
  parseTriagerSettings,
  type TriagerEvent,
  type TriagerSettings,
} from "./settings.js";

const SETTINGS_PATH = "orchestration/orchestrator.json";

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
  try {
    const text = await reader.readFileAtSha(sha, SETTINGS_PATH);
    return parseTriagerSettings(text);
  } catch (err) {
    if (err instanceof GithubFetchError && err.status === 404) {
      return parseTriagerSettings(null);
    }
    throw err;
  }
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
  const { fired, fire429 } = parseTriagerJournal(journalText);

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
