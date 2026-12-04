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
import { orderSiblingsByDependency } from "./order.js";
import { renderBacklog, renderPlan, renderRegister } from "./render.js";
import { formatState, type State } from "./schema.js";
import type { CommitReader } from "../planRegister/registerFetcher.js";
import {
  FileTooLargeError,
  GithubFetchError,
} from "../planRegister/registerFetcher.js";
import { GitConflictError, type GitWriter } from "../planRegister/gitWriter.js";
import type { VersionMarkerWriter } from "../marker/s3Marker.js";
import type { HeldStateWriter } from "../heldState/heldStateStore.js";

export const STATE_PATH = "orchestration/state.json";
/** The journal before P2-N133's rotation: frozen in place as the
 * record up to the cutover commit, readable but never written again
 * (`commitFiles` has no delete). */
export const FROZEN_JOURNAL_PATH = "orchestration/journal.jsonl";
export const JOURNAL_DIR = "orchestration/journal";
export const REGISTER_PATH = "docs/plan-register.md";
export const PLAN_PATH = "docs/plan.md";
export const BACKLOG_PATH = "docs/backlog.md";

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

/** A mutation names what it needs: the file's own record. */
export class NotFoundError extends Error {
  constructor(what: string) {
    super(what);
    this.name = "NotFoundError";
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
   * are outside this node's criteria and are not recorded here. */
  held?: HeldStateWriter;
}

export class StateStore {
  private readonly reader: CommitReader;
  private readonly writer: GitWriter;
  private readonly now: () => Date;
  private readonly marker: VersionMarkerWriter | undefined;
  private readonly held: HeldStateWriter | undefined;

  constructor(options: StateStoreOptions) {
    this.reader = options.reader;
    this.writer = options.writer;
    this.now = options.now ?? (() => new Date());
    this.marker = options.marker;
    this.held = options.held;
  }

  /** Writes the version marker for the commit `write` or
   * `appendJournalLine` just made, best-effort: the record (git) is
   * already committed by the time this runs, so a marker failure
   * never undoes or fails the write — it only leaves the marker
   * stale, caught by the next successful write or by the safety poll
   * (src/view/appScript.ts). */
  private async writeMarker(sha: string): Promise<void> {
    if (!this.marker) return;
    try {
      await this.marker.write(this.reader.owner, this.reader.repo, {
        sha,
        writtenAt: this.now().toISOString(),
        serviceSha: sha,
      });
    } catch (err) {
      console.error(
        "version marker write failed:",
        err instanceof Error ? err.message : String(err),
      );
    }
  }

  /** Records the commit `write` just made in the held state, beside
   * it (node P2-N025, C4; P2-N190): best-effort, like `writeMarker`
   * above — the git commit this call follows already succeeded, and
   * nothing here can undo or fail it. Only `write`'s own commits
   * carry a version; `appendJournalLine`'s do not (outside this
   * node's criteria). */
  private async writeHeldState(
    state: State,
    sha: string,
    journalPath: string,
    journalLine: string,
    message: string,
  ): Promise<void> {
    if (!this.held) return;
    try {
      await this.held.recordMirrored(this.reader.owner, this.reader.repo, {
        state: formatState(state),
        journalPath,
        journalLine,
        message,
        sha,
      });
    } catch (err) {
      console.error(
        "held state record failed:",
        err instanceof Error ? err.message : String(err),
      );
    }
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
   * it again.
   */
  async write(
    message: string,
    mutate: (state: State, context: { baseSha: string }) => WriteEvent,
    step?: (state: State, context: { baseSha: string }) => Promise<void> | void,
  ): Promise<WriteResult> {
    let lastConflict: GitConflictError | null = null;
    let stepRan = false;
    for (let attempt = 0; attempt < 2; attempt += 1) {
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
        await this.writeMarker(result.sha);
        await this.writeHeldState(next, result.sha, journalPath, line, message);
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
          lastConflict = err;
          continue;
        }
        throw err;
      }
    }
    throw lastConflict!;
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
   * head, one retry on a moved head, as `write` does.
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

    let lastConflict: GitConflictError | null = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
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
      try {
        const result = await this.writer.commitFiles({
          branch,
          expectedHeadSha: baseSha,
          message,
          files,
        });
        await this.writeMarker(result.sha);
        return {
          sha: result.sha,
          parentSha: baseSha,
          branch,
          warnings: [],
          warningsElsewhere: [],
        };
      } catch (err) {
        if (err instanceof GitConflictError) {
          lastConflict = err;
          continue;
        }
        throw err;
      }
    }
    throw lastConflict!;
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
   * commit, written before the action it records. Retries once
   * against a moved branch head, like `write`.
   */
  async appendJournalLine(
    message: string,
    buildLine: () => string,
  ): Promise<WriteResult> {
    let lastConflict: GitConflictError | null = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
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
        await this.writeMarker(result.sha);
        return {
          sha: result.sha,
          parentSha: baseSha,
          branch,
          warnings: [],
          warningsElsewhere: [],
        };
      } catch (err) {
        if (err instanceof GitConflictError) {
          lastConflict = err;
          continue;
        }
        throw err;
      }
    }
    throw lastConflict!;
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
