/**
 * The state store (the rebuild plan, milestone 3): reads the state
 * file at a commit, and writes a mutation of it as one commit on the
 * default branch. Every write checks the result and refuses a
 * violation, renders the Markdown register, plan and Backlog from the
 * new state, appends one journal event, and writes only the paths on the
 * allowlist. The branch head the state was read at is the commit's
 * parent; if the branch moved meanwhile the store reads again and
 * retries once. There is no lease and no other store: git is the only
 * state.
 */

import { checkState, childrenOf, type Finding } from "./check.js";
import { stepsNewlyOffered } from "./loop.js";
import { stepOfferedLine } from "./measuresLedger.js";
import { orderSiblingsByDependency } from "./order.js";
import { renderBacklog, renderPlan, renderRegister } from "./render.js";
import { formatState, type State } from "./schema.js";
import { REVIEW_FILE_PATTERN } from "./reviewFile.js";
import type { CommitReader } from "../planRegister/registerFetcher.js";
import {
  FileTooLargeError,
  GithubFetchError,
} from "../planRegister/registerFetcher.js";
import { GitConflictError, type GitWriter } from "../planRegister/gitWriter.js";
import type { VersionMarkerWriter } from "../marker/s3Marker.js";
import {
  HeldStateConflictError,
  HeldStateNotMirroredError,
  HeldStatePendingError,
  type HeldStateItem,
  type HeldStateWriter,
} from "../heldState/heldStateStore.js";
import { type HeldStateMode } from "../heldState/settings.js";
import {
  CHECK_TIME_MARGIN_MS,
  raceWithTimeout,
  remainingBudgetMs,
} from "./checkBudget.js";
import { logWriteStep, recordServiceError } from "./writeLog.js";

export const STATE_PATH = "orchestration/state.json";
export const SETTINGS_PATH = "orchestration/orchestrator.json";
/** The journal before P2-N133's rotation: frozen in place as the
 * record up to the cutover commit, readable but never written again
 * (`commitFiles` has no delete). */
export const FROZEN_JOURNAL_PATH = "orchestration/journal.jsonl";
export const JOURNAL_DIR = "orchestration/journal";
export const REGISTER_PATH = "docs/plan-register.md";
export const PLAN_PATH = "docs/plan.md";
export const BACKLOG_PATH = "docs/backlog.md";

const JOURNAL_FILE_PATTERN = /^orchestration\/journal\/\d{4}-\d{2}\.jsonl$/;

/** The branch name `read` and `write` answer under `HELD_STATE=on`
 * (node P2-N025, C4; this node, P2-N195, criterion 9): every enlisted
 * project's default branch, throughout this service's own
 * conventions ("one commit per change, on the default branch",
 * `docs/process/how-we-work.md`) and every fixture this repository
 * tests against. Reading it with no GitHub call would otherwise need
 * `VersionTable` to carry it, which no project enlisted before this
 * node has recorded; a project whose default branch is not `main`
 * would need that added before turning `on` on for it. */
const HELD_FIRST_BRANCH = "main";

/** The current period's journal file, `date`'s calendar month in
 * UTC: a write reads and commits only this file (P2-N133). */
export function journalPathFor(date: Date): string {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  return `${JOURNAL_DIR}/${year}-${month}.jsonl`;
}

/** The calendar month before `date`'s, in UTC. */
export function previousMonth(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() - 1, 1));
}

/** Whether a service write may touch `path`. Enforced here, so no
 * tool can reach past it: the four rendered/state files, or a
 * calendar-month journal file — never the frozen journal. */
export function isWritablePath(path: string): boolean {
  return (
    path === STATE_PATH ||
    path === REGISTER_PATH ||
    path === PLAN_PATH ||
    path === BACKLOG_PATH ||
    JOURNAL_FILE_PATTERN.test(path) ||
    REVIEW_FILE_PATTERN.test(path)
  );
}

/** The journal event a write appends. `ref` is the commit the write
 * was based on: the new commit's parent. The new commit is the one
 * that carries the line. */
/** The owner's own action, as the view's routes name it (P6-N011,
 * criterion 1): carried onto the `state-written` line only when set,
 * and onto no line written any other way. The decision route sets
 * `decision-close`; the node-action route the action's own name. */
export type WriteEventKind =
  "decision-close" | "approve-start" | "lift-hold" | "accept-review";

export interface WriteEvent {
  task: string | null;
  node: string | null;
  session: string | null;
  note: string;
  kind?: WriteEventKind;
  /** A verify close's review-round file (P6-N052, ./reviewFile.ts),
   * added to this commit beside the state file and its renderings.
   * Absent on every other write. */
  reportFile?: { path: string; content: string };
}

export interface ReadResult {
  state: State | null;
  findings: Finding[];
  ref: string;
  sha: string;
  fetchedAt: string;
  /** The project's held version this read answers, and whether the
   * record (git) has caught up with it — undefined when no held
   * state is configured, or under a mode other than `on` (node
   * P2-N025, C4; this node, P2-N195, criterion 9): a bare `read()`
   * (no `ref`) answers the held state's own current content under
   * `on`, rather than git, so a read straight after a write cannot
   * miss it; `sha` then names `heldVersion`'s last mirrored commit,
   * never the pending one (rule 3), and `heldMirrored` says whether
   * that is the same version. A `ref` given stays a read of the
   * record (rule 5) and never carries these. */
  heldVersion?: number;
  heldMirrored?: boolean;
}

export interface WriteResult {
  /** The new commit. */
  sha: string;
  /** The commit the write was based on. */
  parentSha: string;
  branch: string;
  /** The check's warnings about the node the write named, and its
   * descendants, in full (P2-N081 §4): a task's or decision's subject
   * resolves through its own `node`. */
  warnings: Finding[];
  /** Every other warning the check found over the whole state, whole,
   * for the caller to count and name by subject; the full text is
   * always `plan_read`'s `problems`. */
  warningsElsewhere: Finding[];
  /** The project's held version as of this commit, and whether the
   * record (git) has caught up with it — undefined when no held
   * state is configured, or it carries no status reader (node
   * P2-N025, C4, rule 3; this node, P2-N193, criterion 13): every
   * write's answer cites this commit, so it names both rather than
   * assuming the mirror is never behind. */
  heldVersion?: number;
  heldMirrored?: boolean;
  /** The marker write, or the held-state record, was abandoned because
   * the caller's own remaining time ran out before it finished (node
   * P2-N258, criterion 2): never set when neither is configured or
   * both finished (whether they then succeeded or failed — a thrown
   * failure is still only logged, as it always was). The write itself
   * already committed; only this best-effort follow-up was left
   * running in the background, or never attempted. */
  markerDeferred?: boolean;
  heldStateDeferred?: boolean;
}

/** `held`'s wider shape once a deployment's own `HeldStateStore`
 * (src/heldState/heldStateStore.ts) backs it: `status` is optional so
 * a minimal `HeldStateWriter` test double — one exercising only
 * `recordMirrored` — still satisfies it (node P2-N025, C4, rule 3;
 * this node, P2-N193, criterion 13). Absent `status`, `write` behaves
 * exactly as it did before this node: never pending, no version on
 * the answer. */
export interface HeldStateAccess extends HeldStateWriter {
  status?(owner: string, repo: string): Promise<HeldStateItem | null>;
}

/** `rootId` and every node beneath it, by identifier: the scope a
 * write tool's answer bounds its warnings to (P2-N081 §4). */
function descendantIds(state: State, rootId: string): Set<string> {
  const children = childrenOf(state);
  const out = new Set<string>();
  const visit = (id: string): void => {
    if (out.has(id)) return;
    out.add(id);
    for (const c of children.get(id) ?? []) visit(c.id);
  };
  visit(rootId);
  return out;
}

/** Whether a finding's subject — a node, task or decision identifier,
 * or null — falls in `scope`: a task or decision's subject resolves
 * through its own `node` (P2-N081 §4). */
function subjectInScope(
  state: State,
  scope: ReadonlySet<string>,
  subject: string | null,
): boolean {
  if (subject === null) return false;
  if (scope.has(subject)) return true;
  const task = state.tasks.find((t) => t.id === subject);
  if (task) return scope.has(task.node);
  const decision = state.decisions.find((d) => d.id === subject);
  return (
    decision !== undefined && decision.node !== null && scope.has(decision.node)
  );
}

/** The state at the head does not validate; nothing can be written
 * until it does. */
export class StateUnreadableError extends Error {
  readonly findings: Finding[];
  constructor(sha: string, findings: Finding[]) {
    super(`${STATE_PATH} at ${sha} does not validate`);
    this.name = "StateUnreadableError";
    this.findings = findings;
  }
}

/** The mutation would leave the state invalid; it is refused. `merged`
 * names a pull request a `step` merged earlier in the same `write`
 * call, before a later attempt's trial found this violation: nothing
 * from this call was committed, but those stay merged. */
export class WriteRefusedError extends Error {
  readonly findings: Finding[];
  readonly merged: readonly string[];
  constructor(findings: Finding[], merged: readonly string[] = []) {
    super(
      `the change would violate ${findings.length} invariant(s): ${findings
        .map((f) => `${f.subject ?? "-"}: ${f.message}`)
        .join("; ")}`,
    );
    this.name = "WriteRefusedError";
    this.findings = findings;
    this.merged = merged;
  }
}

/** A mutation names what it needs: the file's own record. */
export class NotFoundError extends Error {
  constructor(what: string) {
    super(what);
    this.name = "NotFoundError";
  }
}

/** The most a compare-and-set write retries a lost race before giving
 * up and saying attempts are spent (P2-N176, criterion 1). */
export const MAX_CONFLICT_RETRIES = 6;

/** The total wall-clock time a write spends retrying a lost
 * compare-and-set, across every attempt — GitHub's own round trips
 * count against it, not only the wait between attempts — before it
 * gives up and says attempts are spent, even if `MAX_CONFLICT_RETRIES`
 * has not yet been reached. */
export const RETRY_BUDGET_MS = 15000;

/** Left free, below the caller's own remaining time
 * (`StateStoreOptions.getRemainingTimeMs`), for the commit this
 * attempt is mid-way through and the post-commit checks' own margin
 * (`CHECK_TIME_MARGIN_MS`, src/model/checkBudget.ts) — so the retry
 * loop stops short of the gateway's own time limit (template.yaml's
 * 29s Lambda timeout) rather than being killed by it with no answer
 * at all (P2-N171's answer-first behaviour). `Infinity` in, `Infinity`
 * out: unbounded outside Lambda, the same convention
 * `remainingBudgetMs` (checkBudget.ts) uses. */
const RETRY_TIME_MARGIN_MS = 8000;

const RETRY_WAIT_MIN_MS = 150;
const RETRY_WAIT_MAX_MS = 900;

function randomRetryWaitMs(): number {
  return (
    RETRY_WAIT_MIN_MS + Math.random() * (RETRY_WAIT_MAX_MS - RETRY_WAIT_MIN_MS)
  );
}

async function realWait(ms: number): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, ms));
}

/** The branch kept moving: `MAX_CONFLICT_RETRIES` attempts, or
 * `RETRY_BUDGET_MS` of wall-clock time, or the caller's own remaining
 * time, was spent and the compare-and-set still lost (P2-N176,
 * criterion 2). Safe to try again — nothing from any attempt was
 * committed — but a person or a session has to do it; `attempts` and
 * `elapsedMs` say how much was already spent trying.
 *
 * Extends `GitConflictError` so that every existing caller matching
 * `instanceof GitConflictError` — a single lost compare-and-set — still
 * matches this, the only shape `write`, `resetState` and
 * `appendJournalLine` ever actually throw for a conflict now that they
 * retry more than once. */
export class WriteAttemptsExhaustedError extends GitConflictError {
  readonly attempts: number;
  readonly elapsedMs: number;
  readonly lastConflict: GitConflictError;

  constructor(
    attempts: number,
    elapsedMs: number,
    lastConflict: GitConflictError,
  ) {
    super(
      lastConflict.branch,
      lastConflict.expectedHeadSha,
      lastConflict.actualHeadSha,
    );
    this.name = "WriteAttemptsExhaustedError";
    this.message = `${lastConflict.message}; ${attempts} attempts over ${Math.round(elapsedMs)}ms, the branch kept moving. Nothing was committed; try again.`;
    this.attempts = attempts;
    this.elapsedMs = elapsedMs;
    this.lastConflict = lastConflict;
  }
}

/** `resetState`'s own document does not parse or validate (P2-N196,
 * specification criterion 10): nothing is committed. Distinct from
 * `StateUnreadableError`, which is about the base state already at
 * the branch head — `resetState` never reads that one at all (F5). */
export class ResetStateInvalidError extends Error {
  readonly findings: Finding[];
  constructor(findings: Finding[]) {
    super(`the state document given does not validate`);
    this.name = "ResetStateInvalidError";
    this.findings = findings;
  }
}

export interface StateStoreOptions {
  reader: CommitReader;
  writer: GitWriter;
  now?: () => Date;
  /** The version marker (node P2-N025, C3): written best-effort after
   * every commit this store makes, so an open page can learn of it
   * with no GitHub read (src/view/routes.ts polls it instead of
   * `/view/<owner>/<repo>/version`). Undefined on a deployment with
   * no marker configured (src/marker/default.ts): every write
   * proceeds exactly as it did before this node. */
  marker?: VersionMarkerWriter;
  /** The held state's writer (node P2-N025, C4; P2-N190): called
   * after every commit `write` makes, beside it, under
   * `HELD_STATE=mirror` — never in place of it, and never able to
   * fail it (the same best-effort shape as `marker` above).
   * Undefined on a deployment with no held state configured
   * (src/heldState/default.ts): every write proceeds exactly as it
   * did before this node. `appendJournalLine`'s journal-only commits
   * are outside this node's criteria and are not recorded here. Its
   * optional `status` is this node's own addition (P2-N193, criterion
   * 13): read before every write proceeds, and again for the answer. */
  held?: HeldStateAccess;
  /** `HELD_STATE`'s own reading (node P2-N025, C4; this node, P2-N195,
   * criteria 9 and 17): `readHeldStateMode()` (src/heldState/settings.ts)
   * in production. `"off"`, the default — every existing caller that
   * does not pass this — and `"mirror"` run `write` and a bare
   * `read()` exactly as before this node: git first, the held state
   * recorded beside it. Only `"on"` reads and writes through the held
   * state with no GitHub call in that path, and only once `held` can
   * (`takePending`, `currentState`); refused outright
   * (`HeldStateNotMirroredError`) for a project the held state has
   * never recorded a mirrored version for, so turning this on can
   * never open a window where neither copy is trustworthy. */
  heldStateMode?: HeldStateMode;
  /** The caller's own remaining time (P2-N171, criterion 1; P2-N176,
   * criterion 1): production wraps the Lambda context's
   * `getRemainingTimeInMillis` (src/lambdaRemainingTime.ts); a test
   * that gives its own answers the budget it wants to force. Absent —
   * every existing test, and any run outside Lambda — means no
   * deadline: a lost compare-and-set retries up to
   * `MAX_CONFLICT_RETRIES` attempts or `RETRY_BUDGET_MS`, exactly as
   * it does in production under Lambda once that budget, too, is
   * spent. */
  getRemainingTimeMs?: () => number;
  /** Test-only: the wait between one losing attempt and the next.
   * Production waits for real (`setTimeout`); a test gives a fast or
   * instrumented one so a retry sequence does not cost real seconds. */
  wait?: (ms: number) => Promise<void>;
}

export class StateStore {
  private readonly reader: CommitReader;
  private readonly writer: GitWriter;
  private readonly now: () => Date;
  private readonly marker: VersionMarkerWriter | undefined;
  private readonly held: HeldStateAccess | undefined;
  private readonly heldStateMode: HeldStateMode;
  private readonly getRemainingTimeMs: () => number;
  private readonly wait: (ms: number) => Promise<void>;

  constructor(options: StateStoreOptions) {
    this.reader = options.reader;
    this.writer = options.writer;
    this.now = options.now ?? (() => new Date());
    this.marker = options.marker;
    this.held = options.held;
    this.heldStateMode = options.heldStateMode ?? "off";
    this.getRemainingTimeMs =
      options.getRemainingTimeMs ?? (() => Number.POSITIVE_INFINITY);
    this.wait = options.wait ?? realWait;
  }

  /**
   * Retries `attempt` against a lost compare-and-set (P2-N176,
   * criteria 1 and 2): `attempt` reads the branch's current head,
   * validates and re-applies its change against it, and commits —
   * exactly what each of `write`, `resetState` and `appendJournalLine`
   * already did on their own single retry, now run again, with a
   * random wait first, as long as none of three budgets is spent:
   * `MAX_CONFLICT_RETRIES` attempts, `RETRY_BUDGET_MS` of wall-clock
   * time across every attempt, and the caller's own remaining time
   * less `RETRY_TIME_MARGIN_MS`. A rejection that is not a
   * `GitConflictError`, nor a `HeldStateConflictError` (this node,
   * P2-N195: `on` mode's own lost compare-and-set, held by DynamoDB
   * rather than git, retried the same way) — the change no longer
   * validates, or anything else — propagates at once; re-reading and
   * re-validating against the new head is `attempt`'s own job, so a
   * change to a different node or decision than the one that landed
   * first never reaches this loop at all. Once a budget is spent, a
   * `GitConflictError` is wrapped in `WriteAttemptsExhaustedError`;
   * a `HeldStateConflictError` is rethrown as itself — nothing existing
   * matches it as a `GitConflictError`, so there is nothing to keep
   * matching by wrapping it. */
  private async retryOnConflict<T>(attempt: () => Promise<T>): Promise<T> {
    const startedAt = Date.now();
    for (let attemptNumber = 1; ; attemptNumber += 1) {
      try {
        return await attempt();
      } catch (err) {
        const isGitConflict = err instanceof GitConflictError;
        const isHeldConflict = err instanceof HeldStateConflictError;
        if (!isGitConflict && !isHeldConflict) throw err;
        const elapsedMs = Date.now() - startedAt;
        const remaining = this.getRemainingTimeMs();
        const remainingOk =
          !Number.isFinite(remaining) || remaining > RETRY_TIME_MARGIN_MS;
        if (
          attemptNumber >= MAX_CONFLICT_RETRIES ||
          elapsedMs >= RETRY_BUDGET_MS ||
          !remainingOk
        ) {
          if (isGitConflict) {
            throw new WriteAttemptsExhaustedError(
              attemptNumber,
              elapsedMs,
              err,
            );
          }
          throw err;
        }
        await this.wait(randomRetryWaitMs());
      }
    }
  }

  /** Bounds a best-effort post-commit step — the marker write, the
   * held-state record, the held-state status read — to what remains
   * of the caller's own time budget (node P2-N258, criterion 2): the
   * same margin and race the post-commit checks use
   * (src/model/checkBudget.ts), so a step that hangs or simply runs
   * long can no longer carry the whole write past the gateway's own
   * time limit with it — the commit this step follows already
   * succeeded, and that answer must still reach the caller. `fn`
   * catches and logs its own failure, same as before this node;
   * answers `true` once `fn` has run to completion within budget,
   * `false` when the budget was already spent or ran out first —
   * `fn` keeps running in the background either way (nothing here
   * cancels it), but nothing further here waits on it. */
  /** `step` and `fields` name this call for `logWriteStep` (node
   * P2-N258, criterion 7): one line per best-effort post-commit step,
   * naming it and how long it ran, `deferred: true` when the budget
   * was already spent or ran out before `fn` finished — never a
   * secret, never file content. */
  private async withinTimeBudget(
    step: string,
    fields: { sha?: string | null },
    fn: () => Promise<void>,
  ): Promise<boolean> {
    const budget = remainingBudgetMs(
      this.getRemainingTimeMs,
      CHECK_TIME_MARGIN_MS,
    );
    if (budget <= 0) {
      logWriteStep(step, 0, { ...fields, deferred: true });
      return false;
    }
    const startedAt = Date.now();
    const finished = await raceWithTimeout(async () => {
      await fn();
      return true;
    }, budget);
    logWriteStep(step, Date.now() - startedAt, {
      ...fields,
      deferred: !finished,
    });
    return finished;
  }

  /** Writes the version marker for the commit `write` or
   * `appendJournalLine` just made, best-effort: the record (git) is
   * already committed by the time this runs, so a marker failure
   * never undoes or fails the write — it only leaves the marker
   * stale until the next successful write. Carries no `unexpected`,
   * so this always clears whatever the webhook route (C5) set
   * (src/marker/s3Marker.ts). `version`, when given, is
   * `attemptHeldFirst`'s own pending version (node P2-N025, C4; this
   * node, P2-N195): every other caller leaves it out, so the marker
   * answers `null` there as before. Answers whether the attempt
   * finished within the caller's remaining time (node P2-N258,
   * criterion 2): `false` means it is left running in the background,
   * never that it failed. */
  private async writeMarker(sha: string, version?: number): Promise<boolean> {
    if (!this.marker) return true;
    return this.withinTimeBudget("marker", { sha }, async () => {
      try {
        await this.marker!.write(this.reader.owner, this.reader.repo, {
          sha,
          writtenAt: this.now().toISOString(),
          serviceSha: sha,
          ...(version !== undefined ? { version } : {}),
        });
      } catch (err) {
        await this.recordStoreError("marker", err);
      }
    });
  }

  /** Refuses while this project's last taken version has not reached
   * the record yet (node P2-N025, C4, rule 3, "nothing irreversible
   * against an unmirrored version"; this node, P2-N193, criterion
   * 13): read before every write's trial, any `step` it runs — a
   * merge, or opening a pull request — and its commit, so none of
   * them happens, and no answer names a commit, ahead of a version
   * the mirror has not caught up with. A no-op when no held state is
   * configured, or it carries no `status` (a minimal `HeldStateWriter`
   * test double): every write proceeds exactly as it did before this
   * node. */
  private async refuseIfPending(): Promise<void> {
    if (!this.held?.status) return;
    const item = await this.held.status(this.reader.owner, this.reader.repo);
    if (item && item.mirroredVersion < item.version) {
      throw new HeldStatePendingError(
        this.reader.owner,
        this.reader.repo,
        item.version,
        item.mirroredVersion,
      );
    }
  }

  /** The project's held-state item for this write's own answer
   * (P2-N193, criterion 13): best-effort, like `writeMarker` and
   * `writeHeldState` below — the commit this call follows already
   * succeeded, and a failed or abandoned read here never fails it,
   * only leaves the answer silent on the version. `null` with no held
   * state configured, no `status`, no item yet, a thrown failure, or
   * the caller's remaining time running out first (node P2-N258,
   * criterion 2) — indistinguishable from "no item yet" on purpose:
   * the answer was already silent on the version in that case too. */
  private async readHeldStatus(): Promise<HeldStateItem | null> {
    if (!this.held?.status) return null;
    let result: HeldStateItem | null = null;
    await this.withinTimeBudget("held-status", {}, async () => {
      try {
        result = await this.held!.status!(this.reader.owner, this.reader.repo);
      } catch (err) {
        await this.recordStoreError("held-status", err);
      }
    });
    return result;
  }

  /** Records the commit `write` or `appendJournalLine` just made in
   * the held state, beside it (node P2-N025, C4; P2-N190; P2-N226):
   * best-effort, like `writeMarker` above — the git commit this call
   * follows already succeeded, and nothing here can undo or fail it.
   * `stateText` is the state file's content as it stands in that
   * commit: `write` passes the state it just formatted and committed;
   * `appendJournalLine` changes no state, so it passes the unchanged
   * text already at the branch head, read before its own commit.
   * Answers whether the attempt finished within the caller's
   * remaining time (node P2-N258, criterion 2): `false` means it is
   * left running in the background, never that it failed. */
  private async writeHeldState(
    stateText: string,
    sha: string,
    journalPath: string,
    journalLine: string,
    message: string,
  ): Promise<boolean> {
    if (!this.held) return true;
    return this.withinTimeBudget("held-state", { sha }, async () => {
      try {
        await this.held!.recordMirrored(this.reader.owner, this.reader.repo, {
          state: stateText,
          journalPath,
          journalLine,
          message,
          sha,
        });
      } catch (err) {
        await this.recordStoreError("held-state", err);
      }
    });
  }

  /** Logs and journals a failure inside one of this store's own
   * best-effort post-commit steps (node P2-N266, criteria 1 and 3):
   * `project` names `this.reader.owner`/`repo` directly, never the
   * ambient request scope, since a step here always belongs to this
   * store's own project whichever request is answering. Appends
   * through `appendBareJournalLine`, never the public
   * `appendJournalLine`: that method's own post-commit steps (the
   * marker, the held state) would call straight back into the very
   * step that just failed, on every retry of a persistent fault. */
  private async recordStoreError(step: string, err: unknown): Promise<void> {
    await recordServiceError(
      (message, buildLine) => this.appendBareJournalLine(message, buildLine),
      step,
      err,
      { project: `${this.reader.owner}/${this.reader.repo}` },
      this.now,
    );
  }

  /** `appendJournalLine`'s own commit, with neither the marker nor
   * the held-state follow-up it otherwise makes: see
   * `recordStoreError` above for why. */
  private async appendBareJournalLine(
    message: string,
    buildLine: () => string,
  ): Promise<void> {
    await this.retryOnConflict(async () => {
      const resolved = await this.reader.resolveRef();
      const baseSha = resolved.sha;
      const journalPath = journalPathFor(this.now());
      const journal = await this.readOptional(baseSha, journalPath);
      const content = appendLine(journal, buildLine());
      const result = await this.writer.commitFiles({
        branch: resolved.ref,
        expectedHeadSha: baseSha,
        message,
        files: new Map([[journalPath, content]]),
        treeSha: resolved.treeSha,
      });
      this.reader.primeContentAtSha?.(result.sha, journalPath, content);
    });
  }

  /**
   * The state at `ref`, or, with none given, the project's current
   * state (node P2-N025, C4; this node, P2-N195, criterion 9, "every
   * read the answer path uses reads the held state"): under
   * `HELD_STATE=on`, with a held version already taken, that bare
   * read answers the held state's own content, with no GitHub call —
   * so a read right after an `on`-mode `write` (the fire check among
   * them, which calls this with no `ref`) sees it, even while its
   * mirror is still pending. `sha` then names `lastMirroredSha`, the
   * record's own last trustworthy commit, never a pending version's
   * (rule 3); `heldVersion`/`heldMirrored` say whether there is a
   * newer one still unmirrored. `ref` given, or no held content taken
   * yet, reads the record itself exactly as before this node (rule 5:
   * a `ref` read stays a read of the record).
   */
  async read(ref?: string): Promise<ReadResult> {
    if (
      ref === undefined &&
      this.heldStateMode === "on" &&
      this.held?.currentState
    ) {
      const current = await this.held.currentState(
        this.reader.owner,
        this.reader.repo,
      );
      if (current) {
        const { state, findings } = parseState(current.state);
        return {
          state,
          findings,
          ref: HELD_FIRST_BRANCH,
          sha: current.item.lastMirroredSha ?? "",
          fetchedAt: this.now().toISOString(),
          heldVersion: current.item.version,
          heldMirrored: current.item.mirroredVersion >= current.item.version,
        };
      }
    }
    const resolved = await this.reader.resolveRef(ref);
    const text = await this.reader.readFileAtSha(resolved.sha, STATE_PATH);
    const { state, findings } = parseState(text);
    return {
      state,
      findings,
      ref: resolved.ref,
      sha: resolved.sha,
      fetchedAt: this.now().toISOString(),
    };
  }

  /** The head of the default branch. */
  async headSha(): Promise<string> {
    return (await this.reader.resolveRef()).sha;
  }

  /** `orchestration/orchestrator.json`'s raw text at one commit, or
   * null when the file does not exist there — `fenceRequired`'s
   * default (P6-N005, child A2) and every other setting's. */
  async readOrchestratorSettingsAt(sha: string): Promise<string | null> {
    const text = await this.readOptional(
      sha,
      "orchestration/orchestrator.json",
    );
    return text === "" ? null : text;
  }

  /** One document's text at one commit (P6-N009, child A1, the
   * `criteria` block): read straight through the reader, so a 404, a
   * `FileTooLargeError` or any other failure is thrown, never
   * swallowed into a default — a caller that cannot read a node's
   * `docs.plan` or `docs.spec` names the reason itself, never guesses
   * the text is empty. */
  async readDocumentAt(sha: string, path: string): Promise<string> {
    return this.reader.readFileAtSha(sha, path);
  }

  /** Whether the repository has a file at `path` at one commit. */
  async fileExistsAt(sha: string, path: string): Promise<boolean> {
    try {
      await this.reader.readFileAtSha(sha, path);
      return true;
    } catch (err) {
      if (err instanceof FileTooLargeError) return true;
      if (err instanceof GithubFetchError && err.status === 404) return false;
      throw err;
    }
  }

  /** `orchestration/orchestrator.json`'s text at one commit, or null
   * when it does not exist there (a 404) — the one case a settings
   * read falls back rather than refuses (P6-N008, "The setting"):
   * every other failure to read is thrown, never swallowed into a
   * default. */
  async readSettingsAt(sha: string): Promise<string | null> {
    try {
      return await this.reader.readFileAtSha(sha, SETTINGS_PATH);
    } catch (err) {
      if (err instanceof GithubFetchError && err.status === 404) return null;
      throw err;
    }
  }

  /** The state at one commit, or null with the findings when it does
   * not validate. */
  async readStateAt(sha: string): Promise<{
    state: State | null;
    findings: Finding[];
  }> {
    return parseState(await this.reader.readFileAtSha(sha, STATE_PATH));
  }

  /**
   * Applies `mutate` to the state at the default branch's head and
   * commits the result. `mutate` edits the state it is given in place
   * and returns the journal event's fields; it may throw
   * `NotFoundError` or `WriteRefusedError` of its own. It is also told
   * the commit the state was read at, the new commit's parent.
   *
   * `step` is an irreversible action (opening a pull request, merging
   * one) a caller needs to run as part of the same close, such as
   * `task_close` or a node's move to `done`. It runs at most once per
   * `write` call, after `mutate` has been trialled on a throwaway copy
   * of the state this attempt read and found no invariant violation
   * (and raised none of `mutate`'s own refusals), and before `mutate`
   * runs again for real on a fresh copy that is committed. So nothing
   * irreversible happens for a close the invariants would refuse. A
   * lost compare-and-set retries both the read and the trial against
   * the branch's new head, up to `retryOnConflict`'s own budget, but
   * reuses `step`'s result rather than running it again.
   */
  async write(
    message: string,
    mutate: (state: State, context: { baseSha: string }) => WriteEvent,
    step?: (state: State, context: { baseSha: string }) => Promise<void> | void,
  ): Promise<WriteResult> {
    const stepRan = { done: false };
    // `on` only once `held` can actually carry a write with no git
    // call (node P2-N025, C4; this node, P2-N195, criterion 9):
    // `mirror`, `off`, or an `on` deployment whose `held` is the
    // minimal test double `attemptGitFirst`'s own tests use, all take
    // today's path unchanged (criterion 17, "turning the setting back
    // restores today's path").
    const heldFirst =
      this.heldStateMode === "on" &&
      this.held?.currentState !== undefined &&
      this.held?.takePending !== undefined;
    return this.retryOnConflict(() =>
      heldFirst
        ? this.attemptHeldFirst(message, mutate, step, stepRan)
        : this.attemptGitFirst(message, mutate, step, stepRan),
    );
  }

  /** `write`'s own body before this node: reads the base state from
   * git, trials and runs `step`, mutates for real, and commits —
   * unchanged, so `HELD_STATE=off` or `mirror` behave exactly as they
   * did (criterion 17). `stepRan` is shared with `attemptHeldFirst`
   * across `retryOnConflict`'s own retries of one `write` call, so a
   * conflict that switches which path answers (never expected, since
   * `heldFirst` is fixed for the whole call) still runs `step` at
   * most once. */
  private async attemptGitFirst(
    message: string,
    mutate: (state: State, context: { baseSha: string }) => WriteEvent,
    step:
      | ((state: State, context: { baseSha: string }) => Promise<void> | void)
      | undefined,
    stepRan: { done: boolean },
  ): Promise<WriteResult> {
    await this.refuseIfPending();
    const readStartedAt = Date.now();
    const resolved = await this.reader.resolveRef();
    const branch = resolved.ref;
    const baseSha = resolved.sha;
    const text = await this.reader.readFileAtSha(baseSha, STATE_PATH);
    const parsed = parseState(text);
    if (parsed.state === null) {
      throw new StateUnreadableError(baseSha, parsed.findings);
    }
    const journalPath = journalPathFor(this.now());
    const journal = await this.readOptional(baseSha, journalPath);
    logWriteStep("read", Date.now() - readStartedAt, { sha: baseSha });

    if (step !== undefined) {
      const trial = structuredClone(parsed.state);
      mutate(trial, { baseSha });
      trial.nodes = orderSiblingsByDependency(trial);
      const trialViolations = checkState(trial).findings.filter(
        (f) => f.severity === "violation",
      );
      if (trialViolations.length > 0) {
        throw new WriteRefusedError(trialViolations);
      }
      if (!stepRan.done) {
        await step(parsed.state, { baseSha });
        stepRan.done = true;
      }
    }

    const next = structuredClone(parsed.state);
    const event = mutate(next, { baseSha });
    next.nodes = orderSiblingsByDependency(next);
    const { findings } = checkState(next);
    const violations = findings.filter((f) => f.severity === "violation");
    if (violations.length > 0) throw new WriteRefusedError(violations);

    const ts = this.now()
      .toISOString()
      .replace(/\.\d{3}Z$/, "Z");
    const line = JSON.stringify({
      ts,
      event: "state-written",
      task: event.task,
      node: event.node,
      stage: null,
      role: null,
      model: null,
      session: event.session,
      ref: baseSha,
      note: event.note,
      kind: event.kind,
    });
    // `step-offered` (P5-N101, child 4, refinement 1): one line for
    // every (node, step) pair this commit newly offers, read off the
    // state before and after rather than taught to each of the many
    // writes that can offer one — a hold lifted, a decision closed,
    // a dependency done, a node added. Appended beside the
    // `state-written` line, in the same commit, never its own.
    const stepOfferedLines = stepsNewlyOffered(parsed.state, next).map((o) =>
      stepOfferedLine({ ts, node: o.node, step: o.step }),
    );
    const journalLine = [line, ...stepOfferedLines].join("\n");
    const files = new Map<string, string>([
      [STATE_PATH, formatState(next)],
      [REGISTER_PATH, renderRegister(next)],
      [PLAN_PATH, renderPlan(next)],
      [BACKLOG_PATH, renderBacklog(next)],
      [journalPath, appendLine(journal, journalLine)],
    ]);
    if (event.reportFile) {
      files.set(event.reportFile.path, event.reportFile.content);
    }
    for (const path of files.keys()) {
      if (!isWritablePath(path)) {
        throw new Error(`refusing to write ${path}: not on the allowlist`);
      }
    }
    const commitStartedAt = Date.now();
    const result = await this.writer.commitFiles({
      branch,
      expectedHeadSha: baseSha,
      message,
      files,
      treeSha: resolved.treeSha,
    });
    logWriteStep("commit", Date.now() - commitStartedAt, { sha: result.sha });
    // A read of this same commit, right after (the checks that follow
    // every write), costs no GitHub call (node P2-N289, criterion 7).
    this.reader.primeContentAtSha?.(
      result.sha,
      STATE_PATH,
      files.get(STATE_PATH)!,
    );
    this.reader.primeContentAtSha?.(
      result.sha,
      journalPath,
      files.get(journalPath)!,
    );
    const markerFinished = await this.writeMarker(result.sha);
    const heldStateFinished = await this.writeHeldState(
      files.get(STATE_PATH)!,
      result.sha,
      journalPath,
      journalLine,
      message,
    );
    const heldStatus = await this.readHeldStatus();
    const warningFindings = findings.filter((f) => f.severity === "warning");
    const scope =
      event.node === null ? new Set<string>() : descendantIds(next, event.node);
    return {
      sha: result.sha,
      parentSha: baseSha,
      branch,
      warnings: warningFindings.filter((f) =>
        subjectInScope(next, scope, f.subject),
      ),
      warningsElsewhere: warningFindings.filter(
        (f) => !subjectInScope(next, scope, f.subject),
      ),
      ...(heldStatus
        ? {
            heldVersion: heldStatus.version,
            heldMirrored: heldStatus.mirroredVersion >= heldStatus.version,
          }
        : {}),
      ...(markerFinished ? {} : { markerDeferred: true }),
      ...(heldStateFinished ? {} : { heldStateDeferred: true }),
    };
  }

  /**
   * `write`'s body under `HELD_STATE=on` (node P2-N025, C4; this
   * node, P2-N195, criterion 9): the base state comes from
   * `held.currentState`, never git, so this makes no GitHub call at
   * all. Refuses outright (`HeldStateNotMirroredError`) when the
   * project has no mirrored version yet — criterion 17 forbids a
   * window where neither copy is trustworthy, and a project that has
   * never run `mirror` has no trustworthy copy to answer with. Takes
   * the next version with `held.takePending` (no commit yet) rather
   * than committing — the mirror consumer (src/heldState/mirror.ts)
   * makes the real commit, asynchronously, from the payload this
   * stores — so `sha`/`parentSha`/`branch` on the answer name the
   * *last mirrored* commit, the record's own last trustworthy one,
   * never this pending version's (rule 3: an answer never cites an
   * unmirrored commit); `heldVersion`/`heldMirrored: false` say a
   * newer one is on its way. The very next `write` on this project
   * finds it pending (`refuseIfPending`, criterion 13) until the
   * mirror lands — by design, not a bug: `on` serializes a project's
   * writes to the mirror's own pace. Writes the marker with this
   * pending version, `sha` unchanged (the spec's "C4 — the held
   * state", "Then the marker"), so an open page's poll sees it before
   * the mirror's own commit lands.
   */
  private async attemptHeldFirst(
    message: string,
    mutate: (state: State, context: { baseSha: string }) => WriteEvent,
    step:
      | ((state: State, context: { baseSha: string }) => Promise<void> | void)
      | undefined,
    stepRan: { done: boolean },
  ): Promise<WriteResult> {
    await this.refuseIfPending();
    const owner = this.reader.owner;
    const repo = this.reader.repo;
    const readStartedAt = Date.now();
    const current = await this.held!.currentState!(owner, repo);
    if (!current || current.item.lastMirroredSha === null) {
      throw new HeldStateNotMirroredError(owner, repo);
    }
    const baseSha = current.item.lastMirroredSha;
    const parsed = parseState(current.state);
    if (parsed.state === null) {
      throw new StateUnreadableError(baseSha, parsed.findings);
    }
    const journalPath = journalPathFor(this.now());
    logWriteStep("read", Date.now() - readStartedAt, { sha: baseSha });

    if (step !== undefined) {
      const trial = structuredClone(parsed.state);
      mutate(trial, { baseSha });
      trial.nodes = orderSiblingsByDependency(trial);
      const trialViolations = checkState(trial).findings.filter(
        (f) => f.severity === "violation",
      );
      if (trialViolations.length > 0) {
        throw new WriteRefusedError(trialViolations);
      }
      if (!stepRan.done) {
        await step(parsed.state, { baseSha });
        stepRan.done = true;
      }
    }

    const next = structuredClone(parsed.state);
    const event = mutate(next, { baseSha });
    next.nodes = orderSiblingsByDependency(next);
    const { findings } = checkState(next);
    const violations = findings.filter((f) => f.severity === "violation");
    if (violations.length > 0) throw new WriteRefusedError(violations);

    const ts = this.now()
      .toISOString()
      .replace(/\.\d{3}Z$/, "Z");
    const line = JSON.stringify({
      ts,
      event: "state-written",
      task: event.task,
      node: event.node,
      stage: null,
      role: null,
      model: null,
      session: event.session,
      ref: baseSha,
      note: event.note,
      kind: event.kind,
    });
    // `step-offered`, as `attemptGitFirst` above writes it.
    const stepOfferedLines = stepsNewlyOffered(parsed.state, next).map((o) =>
      stepOfferedLine({ ts, node: o.node, step: o.step }),
    );
    const journalLine = [line, ...stepOfferedLines].join("\n");

    const commitStartedAt = Date.now();
    const { version } = await this.held!.takePending!(owner, repo, {
      state: formatState(next),
      journalPath,
      journalLine,
      message,
      ...(event.reportFile ? { reportFile: event.reportFile } : {}),
    });
    logWriteStep("commit", Date.now() - commitStartedAt, { sha: baseSha });
    const markerFinished = await this.writeMarker(baseSha, version);

    const warningFindings = findings.filter((f) => f.severity === "warning");
    const scope =
      event.node === null ? new Set<string>() : descendantIds(next, event.node);
    return {
      sha: baseSha,
      parentSha: baseSha,
      branch: HELD_FIRST_BRANCH,
      warnings: warningFindings.filter((f) =>
        subjectInScope(next, scope, f.subject),
      ),
      warningsElsewhere: warningFindings.filter(
        (f) => !subjectInScope(next, scope, f.subject),
      ),
      heldVersion: version,
      heldMirrored: false,
      ...(markerFinished ? {} : { markerDeferred: true }),
    };
  }

  /**
   * `project_reset`'s own entry point (P2-N196, specification §4):
   * overwrites this project's state file, its three renderings and
   * the journal in one commit, from a complete document given here —
   * never a mutation of what is already there. Unlike `write`, this
   * never reads or parses the base state at the branch head (F5), so
   * it succeeds even when that document does not validate (D293's
   * case): `baseSha` is read only to resolve the branch and to decide
   * whether the previous month's journal file exists there.
   *
   * `stateText` is parsed and checked by `parseState` (which calls
   * `checkState`); a document that fails either, or that checks out
   * with a violation, is refused as `ResetStateInvalidError`, nothing
   * committed. What commits: the state file formatted as a write
   * formats it, the three renderings rendered from it, the current
   * month's journal file replaced outright with the reset's own
   * single `state-written` line (never appended to), and the
   * previous month's file emptied when it exists at `baseSha` —
   * `write` can do neither (F5). One conditional commit on the branch
   * head, retried on a moved head as `write` does (`retryOnConflict`).
   * Writes the marker and the held state after the commit, exactly as
   * `write`'s own `attemptGitFirst` does, so a reset leaves neither
   * stale (node P2-N025, C4; this node, P2-N195).
   */
  async resetState(
    message: string,
    stateText: string,
    event: { session: string | null; note: string },
  ): Promise<WriteResult> {
    const parsed = parseState(stateText);
    const violations = parsed.findings.filter(
      (f) => f.severity === "violation",
    );
    if (parsed.state === null || violations.length > 0) {
      throw new ResetStateInvalidError(parsed.findings);
    }
    const state = parsed.state;

    return this.retryOnConflict(async () => {
      const resolved = await this.reader.resolveRef();
      const branch = resolved.ref;
      const baseSha = resolved.sha;
      const currentMonthPath = journalPathFor(this.now());
      const previousMonthPath = journalPathFor(previousMonth(this.now()));
      const previousMonthExists = await this.fileExistsAt(
        baseSha,
        previousMonthPath,
      );

      const line = JSON.stringify({
        ts: this.now()
          .toISOString()
          .replace(/\.\d{3}Z$/, "Z"),
        event: "state-written",
        task: null,
        node: null,
        stage: null,
        role: null,
        model: null,
        session: event.session,
        ref: baseSha,
        note: event.note,
      });

      const files = new Map<string, string>([
        [STATE_PATH, formatState(state)],
        [REGISTER_PATH, renderRegister(state)],
        [PLAN_PATH, renderPlan(state)],
        [BACKLOG_PATH, renderBacklog(state)],
        [currentMonthPath, line + "\n"],
        ...(previousMonthExists ? ([[previousMonthPath, ""]] as const) : []),
      ]);
      for (const path of files.keys()) {
        if (!isWritablePath(path)) {
          throw new Error(`refusing to write ${path}: not on the allowlist`);
        }
      }
      const commitStartedAt = Date.now();
      const result = await this.writer.commitFiles({
        branch,
        expectedHeadSha: baseSha,
        message,
        files,
        treeSha: resolved.treeSha,
      });
      logWriteStep("commit", Date.now() - commitStartedAt, {
        sha: result.sha,
      });
      this.reader.primeContentAtSha?.(
        result.sha,
        STATE_PATH,
        files.get(STATE_PATH)!,
      );
      this.reader.primeContentAtSha?.(
        result.sha,
        currentMonthPath,
        files.get(currentMonthPath)!,
      );
      const markerFinished = await this.writeMarker(result.sha);
      const heldStateFinished = await this.writeHeldState(
        files.get(STATE_PATH)!,
        result.sha,
        currentMonthPath,
        line,
        message,
      );
      return {
        sha: result.sha,
        parentSha: baseSha,
        branch,
        warnings: [],
        warningsElsewhere: [],
        ...(markerFinished ? {} : { markerDeferred: true }),
        ...(heldStateFinished ? {} : { heldStateDeferred: true }),
      };
    });
  }

  private async readOptional(sha: string, path: string): Promise<string> {
    try {
      return await this.reader.readFileAtSha(sha, path);
    } catch (err) {
      if (err instanceof GithubFetchError && err.status === 404) return "";
      throw err;
    }
  }

  /** The journal's content at one commit, bounded at two periods: the
   * current calendar month's file and the previous one, concatenated
   * in order, each "" when it does not exist there yet (P2-N133,
   * criterion 3). The frozen pre-rotation journal is not read here. */
  async readJournalAt(sha: string): Promise<string> {
    return this.readJournalMonths(sha, 2);
  }

  /**
   * The journal's content at one commit, bounded at `count` calendar
   * months counting back from the current one, concatenated oldest
   * first, each "" when it does not exist there yet (P6-N010, F7,
   * criterion 10): `readJournalAt`'s own two-month read stays as it
   * was, now expressed in terms of this; the fire check and `run_read`
   * both read six, so a run's own `run-started` line is not lost to a
   * budget left open across a run of quiet months. The frozen
   * pre-rotation journal is not read here.
   */
  async readJournalMonths(sha: string, count: number): Promise<string> {
    const now = this.now();
    const months: Date[] = [now];
    for (let i = 1; i < count; i += 1) {
      months.push(previousMonth(months[months.length - 1]!));
    }
    months.reverse();
    let out = "";
    for (const month of months) {
      out += await this.readOptional(sha, journalPathFor(month));
    }
    return out;
  }

  /**
   * Appends one line to the journal and commits it alone: no
   * invariant check and no rendering, because nothing in
   * `orchestration/state.json` changes. For an event `write`'s own
   * fixed `state-written` line does not shape — the fire ledger's
   * `fired` and `fire-429` lines (src/fire/run.ts) — each its own
   * commit, written before the action it records. Retried against a
   * moved branch head, like `write` (`retryOnConflict`).
   *
   * Under `HELD_STATE=mirror` this commit takes a held-state version
   * too (node P2-N226, criterion 1), beside `write`'s own, so the
   * mirror omits no journal-only action before the cutover: the state
   * text is unchanged by this call, so the version carries the text
   * already at the branch head rather than reformatting it.
   */
  async appendJournalLine(
    message: string,
    buildLine: () => string,
  ): Promise<WriteResult> {
    return this.appendJournalLines(message, () => [buildLine()]);
  }

  /**
   * Appends one or more lines to the journal and commits them all
   * together, in order, as one commit (node P2-N289, criterion 6): a
   * checks run's own resumed lines, for however many backlog entries
   * one run drains, are one call to this rather than one
   * `appendJournalLine` commit per entry. `appendJournalLine` above is
   * this with one line. No invariant check and no rendering, because
   * nothing in `orchestration/state.json` changes. Retried against a
   * moved branch head, like `write` (`retryOnConflict`).
   *
   * Under `HELD_STATE=mirror` this commit takes a held-state version
   * too (node P2-N226, criterion 1), beside `write`'s own, so the
   * mirror omits no journal-only action before the cutover: the state
   * text is unchanged by this call, so the version carries the text
   * already at the branch head rather than reformatting it.
   */
  async appendJournalLines(
    message: string,
    buildLines: () => string[],
  ): Promise<WriteResult> {
    return this.retryOnConflict(async () => {
      const resolved = await this.reader.resolveRef();
      const branch = resolved.ref;
      const baseSha = resolved.sha;
      const journalPath = journalPathFor(this.now());
      const journal = await this.readOptional(baseSha, journalPath);
      const lines = buildLines();
      // Only read when a held writer is configured: with the setting
      // off, this call makes no extra read and behaves exactly as it
      // did before this node (criterion 3).
      const stateText = this.held
        ? await this.reader.readFileAtSha(baseSha, STATE_PATH)
        : null;
      let content = journal;
      for (const line of lines) content = appendLine(content, line);
      const files = new Map<string, string>([[journalPath, content]]);
      const result = await this.writer.commitFiles({
        branch,
        expectedHeadSha: baseSha,
        message,
        files,
        treeSha: resolved.treeSha,
      });
      this.reader.primeContentAtSha?.(result.sha, journalPath, content);
      const markerFinished = await this.writeMarker(result.sha);
      const heldStateFinished =
        stateText !== null
          ? await this.writeHeldState(
              stateText,
              result.sha,
              journalPath,
              lines.join("\n"),
              message,
            )
          : true;
      return {
        sha: result.sha,
        parentSha: baseSha,
        branch,
        warnings: [],
        warningsElsewhere: [],
        ...(markerFinished ? {} : { markerDeferred: true }),
        ...(heldStateFinished ? {} : { heldStateDeferred: true }),
      };
    });
  }
}

/** Appends `line` to `text`, inserting the missing newline when `text`
 * does not already end with one. Shared with the mirror consumer
 * (src/heldState/mirror.ts, P2-N190), which reproduces this same
 * append when it finds the record genuinely behind. */
export function appendLine(text: string, line: string): string {
  if (text === "") return line + "\n";
  return (text.endsWith("\n") ? text : text + "\n") + line + "\n";
}

export function parseState(text: string): {
  state: State | null;
  findings: Finding[];
} {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (err) {
    return {
      state: null,
      findings: [
        {
          severity: "violation",
          invariant: 1,
          subject: null,
          message: `${STATE_PATH} is not JSON: ${err instanceof Error ? err.message : String(err)}`,
        },
      ],
    };
  }
  return checkState(value);
}
