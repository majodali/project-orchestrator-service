/**
 * The state store (the rebuild plan, milestone 3): reads the state
 * file at a commit, and writes a mutation of it as one commit on the
 * default branch. Every write checks the result and refuses a
 * violation, renders the Markdown register, plan and Backlog from the
 * new state, appends one journal event, and writes only the paths on the
 * allowlist. The branch head the state was read at is the commit's
 * parent; if the branch moved meanwhile the store reads again and
 * retries, up to `WRITE_RETRY_MAX_ATTEMPTS` tries in all and
 * `WRITE_RETRY_BUDGET_MS` of cumulative, jittered wait between them
 * (P2-N176, criterion 1), each wait random so two sessions retrying at
 * once are unlikely to meet the same head again at the same moment.
 * There is no lease and no other store: git is the only state.
 */

import { checkState, childrenOf, type Finding } from "./check.js";
import { orderSiblingsByDependency } from "./order.js";
import { renderBacklog, renderPlan, renderRegister } from "./render.js";
import { formatState, type State } from "./schema.js";
import type { CommitReader } from "../planRegister/registerFetcher.js";
import {
  FileTooLargeError,
  GithubFetchError,
} from "../planRegister/registerFetcher.js";
import { GitConflictError, type GitWriter } from "../planRegister/gitWriter.js";

export const STATE_PATH = "orchestration/state.json";
/** The journal before P2-N133's rotation: frozen in place as the
 * record up to the cutover commit, readable but never written again
 * (`commitFiles` has no delete). */
export const FROZEN_JOURNAL_PATH = "orchestration/journal.jsonl";
export const JOURNAL_DIR = "orchestration/journal";
export const REGISTER_PATH = "docs/plan-register.md";
export const PLAN_PATH = "docs/plan.md";
export const BACKLOG_PATH = "docs/backlog.md";

/** How many times a write tries the compare-and-set before it gives up:
 * the first try plus this many retries (P2-N176, criterion 1). */
export const WRITE_RETRY_MAX_ATTEMPTS = 5;
/** The total time, in milliseconds, a write's own backoff may spend
 * waiting between retries; a retry whose wait would push the running
 * total past this refuses instead of waiting. Chosen, with the attempt
 * bound above, so the whole retry — the waits and each attempt's own
 * GitHub round trips — stays well inside the gateway's own time limit
 * (template.yaml's 29s Lambda timeout and the enlistment file's 30s
 * per-server timeout, the same bound `ensureMerged` keeps its own
 * retries under; P2-N171's answer-first behaviour leaves this the
 * governing limit) (P2-N176, criterion 1). */
export const WRITE_RETRY_BUDGET_MS = 9_000;
/** The jittered wait between one retry and the next, in milliseconds:
 * never shorter than this. */
export const WRITE_RETRY_MIN_WAIT_MS = 150;
/** The jittered wait between one retry and the next, in milliseconds:
 * never longer than this. */
export const WRITE_RETRY_MAX_WAIT_MS = 700;

const JOURNAL_FILE_PATTERN = /^orchestration\/journal\/\d{4}-\d{2}\.jsonl$/;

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
    JOURNAL_FILE_PATTERN.test(path)
  );
}

/** The journal event a write appends. `ref` is the commit the write
 * was based on: the new commit's parent. The new commit is the one
 * that carries the line. */
export interface WriteEvent {
  task: string | null;
  node: string | null;
  session: string | null;
  note: string;
}

export interface ReadResult {
  state: State | null;
  findings: Finding[];
  ref: string;
  sha: string;
  fetchedAt: string;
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

/** The compare-and-set lost on every attempt a write's own retry
 * allowed: `attempts` names how many tries it made in all, `waitedMs`
 * how much of the retry budget its backoff spent waiting between them
 * (P2-N176, criterion 2). It is a `GitConflictError` — naming the same
 * branch and the last attempt's expected and actual head — so nothing
 * that already catches that error catches less than before; this adds
 * only the message saying the attempts are spent. */
export class WriteConflictExhaustedError extends GitConflictError {
  readonly attempts: number;
  readonly waitedMs: number;
  constructor(last: GitConflictError, attempts: number, waitedMs: number) {
    super(last.branch, last.expectedHeadSha, last.actualHeadSha);
    this.name = "WriteConflictExhaustedError";
    this.attempts = attempts;
    this.waitedMs = waitedMs;
    this.message = `${last.message}; the write tried ${attempts} time${attempts === 1 ? "" : "s"} in all, waiting ${waitedMs}ms between tries, and ${last.branch} kept moving every time. The attempts are spent.`;
  }
}

/** A mutation names what it needs: the file's own record. */
export class NotFoundError extends Error {
  constructor(what: string) {
    super(what);
    this.name = "NotFoundError";
  }
}

export interface StateStoreOptions {
  reader: CommitReader;
  writer: GitWriter;
  now?: () => Date;
  /** Test-only: replaces the real wait between conflict retries
   * (P2-N176, criterion 1) with one that resolves at once but still
   * records how long it was asked to wait. Production waits for real. */
  wait?: (ms: number) => Promise<void>;
  /** Test-only: replaces `Math.random` as the source of the jittered
   * wait between conflict retries (P2-N176, criterion 1), so a test can
   * make the jitter land on a chosen point in its range. */
  random?: () => number;
}

export class StateStore {
  private readonly reader: CommitReader;
  private readonly writer: GitWriter;
  private readonly now: () => Date;
  private readonly wait: (ms: number) => Promise<void>;
  private readonly random: () => number;

  constructor(options: StateStoreOptions) {
    this.reader = options.reader;
    this.writer = options.writer;
    this.now = options.now ?? (() => new Date());
    this.wait =
      options.wait ??
      ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.random = options.random ?? Math.random;
  }

  /** The wait before the next retry, jittered between
   * `WRITE_RETRY_MIN_WAIT_MS` and `WRITE_RETRY_MAX_WAIT_MS`, or `null`
   * when there is to be no next retry: `attemptsTried` has already
   * reached `WRITE_RETRY_MAX_ATTEMPTS`, or the jittered wait would push
   * `waitedMsSoFar` past `WRITE_RETRY_BUDGET_MS` (P2-N176, criterion 1).
   * Shared by `write` and `appendJournalLine`, so both attempts and
   * budget bound the same way. */
  private nextRetryWaitMs(
    attemptsTried: number,
    waitedMsSoFar: number,
  ): number | null {
    if (attemptsTried >= WRITE_RETRY_MAX_ATTEMPTS) return null;
    const ms = Math.round(
      WRITE_RETRY_MIN_WAIT_MS +
        this.random() * (WRITE_RETRY_MAX_WAIT_MS - WRITE_RETRY_MIN_WAIT_MS),
    );
    if (waitedMsSoFar + ms > WRITE_RETRY_BUDGET_MS) return null;
    return ms;
  }

  async read(ref?: string): Promise<ReadResult> {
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
   * `GitConflictError` retries both the read and the trial against the
   * branch's new head, but reuses `step`'s result rather than running
   * it again. Since each retry re-trials `mutate` fresh, a change that
   * landed first against a different node or decision never by itself
   * causes a refusal — only a change that no longer validates, or that
   * `mutate` itself refuses against the new state, does (P2-N176,
   * criterion 2). Retries up to `WRITE_RETRY_MAX_ATTEMPTS` times in
   * all, waiting a random, bounded `nextRetryWaitMs` between them; once
   * that is spent, throws `WriteConflictExhaustedError` naming how many
   * tries it made and how long it waited.
   */
  async write(
    message: string,
    mutate: (state: State, context: { baseSha: string }) => WriteEvent,
    step?: (state: State, context: { baseSha: string }) => Promise<void> | void,
  ): Promise<WriteResult> {
    let stepRan = false;
    let attempts = 0;
    let waitedMs = 0;
    for (;;) {
      attempts += 1;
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
        if (!stepRan) {
          await step(parsed.state, { baseSha });
          stepRan = true;
        }
      }

      const next = structuredClone(parsed.state);
      const event = mutate(next, { baseSha });
      next.nodes = orderSiblingsByDependency(next);
      const { findings } = checkState(next);
      const violations = findings.filter((f) => f.severity === "violation");
      if (violations.length > 0) throw new WriteRefusedError(violations);

      const line = JSON.stringify({
        ts: this.now()
          .toISOString()
          .replace(/\.\d{3}Z$/, "Z"),
        event: "state-written",
        task: event.task,
        node: event.node,
        stage: null,
        role: null,
        model: null,
        session: event.session,
        ref: baseSha,
        note: event.note,
      });
      const files = new Map<string, string>([
        [STATE_PATH, formatState(next)],
        [REGISTER_PATH, renderRegister(next)],
        [PLAN_PATH, renderPlan(next)],
        [BACKLOG_PATH, renderBacklog(next)],
        [journalPath, appendLine(journal, line)],
      ]);
      for (const path of files.keys()) {
        if (!isWritablePath(path)) {
          throw new Error(`refusing to write ${path}: not on the allowlist`);
        }
      }
      try {
        const result = await this.writer.commitFiles({
          branch,
          expectedHeadSha: baseSha,
          message,
          files,
        });
        const warningFindings = findings.filter(
          (f) => f.severity === "warning",
        );
        const scope =
          event.node === null
            ? new Set<string>()
            : descendantIds(next, event.node);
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
        };
      } catch (err) {
        if (err instanceof GitConflictError) {
          const nextWait = this.nextRetryWaitMs(attempts, waitedMs);
          if (nextWait === null) {
            throw new WriteConflictExhaustedError(err, attempts, waitedMs);
          }
          waitedMs += nextWait;
          await this.wait(nextWait);
          continue;
        }
        throw err;
      }
    }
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
   * commit, written before the action it records. Retries against a
   * moved branch head the same way `write` does, up to
   * `WRITE_RETRY_MAX_ATTEMPTS` tries and `WRITE_RETRY_BUDGET_MS` of
   * waiting (P2-N176, criterion 1), throwing
   * `WriteConflictExhaustedError` once that is spent.
   */
  async appendJournalLine(
    message: string,
    buildLine: () => string,
  ): Promise<WriteResult> {
    let attempts = 0;
    let waitedMs = 0;
    for (;;) {
      attempts += 1;
      const resolved = await this.reader.resolveRef();
      const branch = resolved.ref;
      const baseSha = resolved.sha;
      const journalPath = journalPathFor(this.now());
      const journal = await this.readOptional(baseSha, journalPath);
      const files = new Map<string, string>([
        [journalPath, appendLine(journal, buildLine())],
      ]);
      try {
        const result = await this.writer.commitFiles({
          branch,
          expectedHeadSha: baseSha,
          message,
          files,
        });
        return {
          sha: result.sha,
          parentSha: baseSha,
          branch,
          warnings: [],
          warningsElsewhere: [],
        };
      } catch (err) {
        if (err instanceof GitConflictError) {
          const nextWait = this.nextRetryWaitMs(attempts, waitedMs);
          if (nextWait === null) {
            throw new WriteConflictExhaustedError(err, attempts, waitedMs);
          }
          waitedMs += nextWait;
          await this.wait(nextWait);
          continue;
        }
        throw err;
      }
    }
  }
}

function appendLine(text: string, line: string): string {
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
