/**
 * The fire ledger: the `fired` and `fire-429` lines `orchestration/
 * journal.jsonl` carries alongside the store's own `state-written`
 * lines (P2-N048, design 3). Parsing only, no I/O: `src/fire/run.ts`
 * reads the file and hands its text here.
 */

import type { State } from "../model/schema.js";

export interface FiredLine {
  readonly ts: string;
  readonly node: string;
  readonly step: string;
  /** The scheduled task's `trig_` identifier, not a plan task ID. */
  readonly task: string;
  /** The session whose write this fire followed, or null when none
   * was given. Never the session the fire goes on to create: this
   * line is written before that session exists (criterion 2). */
  readonly session: string | null;
  /** How long the node and step had stood offered, whole seconds,
   * from the last matching `step-offered` line in the journal at head
   * to this fire (node P2-N293, criterion 8) — a tick's own fire
   * above all, so this class of standstill is countable afterwards.
   * Absent on a fire the journal at head carries no matching
   * `step-offered` line for (an earlier month's own line, say), and
   * on every `fired` line written before this node: `parseJournal`
   * below still accepts one without it. */
  readonly offeredForSeconds?: number;
}

export interface Fire429Line {
  readonly ts: string;
  /** The scheduled task's `trig_` identifier the 429 named. */
  readonly task: string;
  /** The ISO timestamp the endpoint's `Retry-After` resolves to:
   * firing stays off for this task until then. */
  readonly retryAfter: string;
}

/** Written for a fire whose `fired` line went on to answer no session
 * at all (P2-N154, criterion 1): the call failed with something other
 * than the 429 `Fire429Line` already covers, or it answered 2xx with
 * no session identifier. `session-unconfirmed` (P2-N252, criterion 1)
 * is the one case the endpoint did answer a session for: the write
 * that would have tied it to this fire (`appendFiredSessionWithRetry`,
 * `src/fire/run.ts`) failed on both its attempts, so this line is the
 * only trace of that fire's outcome — the live journal's own evidence
 * (several `fired` lines with neither a `fired-session` nor a
 * `fire-no-session` line, and zero `fire-no-session` lines in the
 * month: the failure was silent, logged only to the function's own
 * logs, before this line existed). Tied to its `fired` line the same
 * way `FiredSessionLine` is, by `ts`, `node`, `step` and `task` — the
 * two lines are mutually exclusive outcomes of the same fire. */
export interface FireNoSessionLine {
  readonly ts: string;
  readonly node: string;
  readonly step: string;
  readonly task: string;
  readonly reason: "call-failed" | "no-session-id" | "session-unconfirmed";
  /** The call's HTTP status, when the failure was one; null for
   * `no-session-id` and `session-unconfirmed`, whose call answered
   * 2xx. */
  readonly status: number | null;
  /** Bounded the same way `src/fire/client.ts`'s `safeText` bounds a
   * response body: never the full body, never a token. For
   * `session-unconfirmed`, names the session the endpoint answered,
   * so a human reading the journal can still find it. */
  readonly detail: string;
}

/** Written after a successful fire call, tied to the `fired` line
 * that preceded it by matching `ts`, `node`, `step` and `task`: the
 * provenance gap D127 and P2-N047's record named — which session a
 * fire started (owner, 2026-11-24, note (b)). */
export interface FiredSessionLine {
  readonly ts: string;
  readonly node: string;
  readonly step: string;
  readonly task: string;
  readonly sessionId: string;
  readonly sessionUrl: string;
}

/** Opened by the tool call that merges a pull request, after its write
 * commits and before the fire check (P2-N080, F6): one per merge the
 * service makes. `task` and `session` are the ones named by the write
 * that merged, never a later session. */
export interface MergeWatchLine {
  readonly ts: string;
  readonly repository: string;
  readonly sha: string;
  readonly pr: string;
  readonly node: string;
  readonly task: string | null;
  readonly session: string | null;
}

export const MERGE_WATCH_CLOSING_EVENTS = [
  "merge-watch-passed",
  "merge-watch-failed",
  "merge-watch-none",
  "merge-watch-unread",
] as const;
export type MergeWatchClosingEvent =
  (typeof MERGE_WATCH_CLOSING_EVENTS)[number];

/** Closes a `MergeWatchLine` of the same `repository` and `sha`:
 * `merge-watch-failed` names the decision it opened; `merge-watch-unread`
 * names why it gave up reading one — `running`, still unfinished at the
 * verdict bound, or `count`, left unread by the read cap. */
export interface MergeWatchCloseLine {
  readonly ts: string;
  readonly event: MergeWatchClosingEvent;
  readonly repository: string;
  readonly sha: string;
  readonly decision?: string;
  readonly reason?: "running" | "count";
  /** Each check GitHub reported failing, named and linked: present
   * only on the `merge-watch-failed` close that opened `decision`,
   * never on a later duplicate (P2-N080, criterion 11). What the
   * landing and node pages name beside the open watch (P2-N080, C2,
   * criterion 1). */
  readonly failing?: readonly { name: string; detailsUrl: string | null }[];
}

/** Written by `preview_reserve` (P2-N194, D473) when a previewed
 * repository's stack is free: the one caller holding it until its
 * task closes or it releases explicitly. `pr` stands in for
 * `MergeWatchLine`'s `sha` (section 1): the verified node's first
 * pull request — one line for the whole node's reservation, never
 * one per pull request. */
export interface PreviewReservedLine {
  readonly ts: string;
  readonly repository: string;
  readonly pr: string;
  readonly node: string;
  readonly task: string;
  readonly session: string | null;
}

/** Closes one `PreviewReservedLine` of the same `repository` and
 * `task`: written by `preview_reserve` with `release: true`. A
 * reservation also lifts, with no line of its own, once its task is
 * no longer open (F1) — `activePreviewReservation` reads that from
 * the state, not the journal. */
export interface PreviewReleasedLine {
  readonly ts: string;
  readonly repository: string;
  readonly task: string;
}

/** Opened by the `deployment_review` webhook's `requested` delivery
 * (P5-N096 child A; D601 — the webhook, not the plan's page-load
 * read): one per workflow run GitHub holds at an environment with a
 * required reviewer. `runId` is the workflow run's own id, as a
 * string the way `pr` already is elsewhere in this file. */
export interface DeploymentWaitLine {
  readonly ts: string;
  readonly repository: string;
  readonly runId: string;
  readonly workflow: string;
  readonly environment: string;
  readonly sha: string;
  readonly url: string;
}

/** Closes a `DeploymentWaitLine` of the same `repository` and
 * `runId`: written on the webhook's `rejected` delivery, or on
 * `approved` once no required reviewer is still outstanding (the run
 * is no longer `waiting`). `status` and `conclusion` come straight
 * from that same delivery's own `workflow_run`, never a confirming
 * read — null when the delivery did not carry one. */
export interface DeploymentWaitClearedLine {
  readonly ts: string;
  readonly repository: string;
  readonly runId: string;
  readonly status: string | null;
  readonly conclusion: string | null;
}

export interface ParsedJournal {
  readonly fired: readonly FiredLine[];
  readonly fire429: readonly Fire429Line[];
  readonly firedSession: readonly FiredSessionLine[];
  readonly fireNoSession: readonly FireNoSessionLine[];
  readonly mergeWatchOpens: readonly MergeWatchLine[];
  readonly mergeWatchCloses: readonly MergeWatchCloseLine[];
  readonly previewReserved: readonly PreviewReservedLine[];
  readonly previewReleased: readonly PreviewReleasedLine[];
  readonly deploymentWaitOpens: readonly DeploymentWaitLine[];
  readonly deploymentWaitCloses: readonly DeploymentWaitClearedLine[];
}

function isMergeWatchClosingEvent(
  value: unknown,
): value is MergeWatchClosingEvent {
  return (
    typeof value === "string" &&
    (MERGE_WATCH_CLOSING_EVENTS as readonly string[]).includes(value)
  );
}

/** A `state-written` line whose note is a claim, read back for the
 * node a fired session is offered (P2-N122): which session, if any,
 * opened a task, and on which node. */
export interface TaskOpenLine {
  readonly ts: string;
  readonly task: string;
  readonly node: string;
  readonly session: string | null;
}

/** How long a `fired-session` line stays eligible to match a caller's
 * `session` (P2-N122, design 1). */
export const FIRED_FOR_WINDOW_HOURS = 6;

/** One `decision_close` of the store's own `state-written` lines
 * (`src/model/mutations.ts`'s `closeDecision`), read back for the
 * fire check's recovery rule (P2-N082, criterion 1): a closed
 * too-many-attempts report restarts the bare-attempt count for its
 * node at the moment the owner's answer committed. */
export interface DecisionCloseLine {
  readonly ts: string;
  readonly node: string | null;
  readonly decisionId: string;
  readonly chosen: string;
}

/** The `merge-watch` line a merge opens, as `appendJournalLine` writes
 * it (P2-N080, F6). */
export function mergeWatchOpenLine(line: MergeWatchLine): string {
  return JSON.stringify({ event: "merge-watch", ...line });
}

/** One of the four lines that closes a `merge-watch` line. */
export function mergeWatchCloseLine(line: MergeWatchCloseLine): string {
  return JSON.stringify(line);
}

/** The `deployment-wait` line the `deployment_review` webhook writes
 * on a `requested` delivery. */
export function deploymentWaitLine(line: DeploymentWaitLine): string {
  return JSON.stringify({ event: "deployment-wait", ...line });
}

/** The `deployment-wait-cleared` line the `deployment_review` webhook
 * writes on an `approved` or `rejected` delivery that ends the
 * wait. */
export function deploymentWaitClearedLine(
  line: DeploymentWaitClearedLine,
): string {
  return JSON.stringify({ event: "deployment-wait-cleared", ...line });
}

/** The `preview-reserved` line `preview_reserve` writes to take a
 * free stack (section 1). */
export function previewReservedLine(line: PreviewReservedLine): string {
  return JSON.stringify({ event: "preview-reserved", ...line });
}

/** The `preview-released` line `preview_reserve` writes to release a
 * stack it holds. */
export function previewReleasedLine(line: PreviewReleasedLine): string {
  return JSON.stringify({ event: "preview-released", ...line });
}

function isString(value: unknown): value is string {
  return typeof value === "string";
}

/** `value` as a `merge-watch-failed` close's `failing` list: every
 * entry names a check and either links or does not. Anything else —
 * absent, not an array, or one malformed entry — answers false, so
 * the line is read with `failing` left out rather than a guess. */
function isFailingList(
  value: unknown,
): value is { name: string; detailsUrl: string | null }[] {
  return (
    Array.isArray(value) &&
    value.every((f) => {
      if (typeof f !== "object" || f === null) return false;
      const rec = f as Record<string, unknown>;
      return (
        isString(rec.name) &&
        (rec.detailsUrl === null || isString(rec.detailsUrl))
      );
    })
  );
}

function parseLine(raw: string): Record<string, unknown> | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : null;
}

/** `obj` as a `decision_close` line, or null when it is some other
 * `state-written` line, or not one at all. */
function asDecisionClose(
  obj: Record<string, unknown>,
): DecisionCloseLine | null {
  if (
    obj.event !== "state-written" ||
    !isString(obj.ts) ||
    !isString(obj.note)
  ) {
    return null;
  }
  const m = /^decision_close (\S+): ([\s\S]*)$/.exec(obj.note);
  if (!m) return null;
  return {
    ts: obj.ts,
    node: isString(obj.node) ? obj.node : null,
    decisionId: m[1]!,
    chosen: m[2]!,
  };
}

/** Every `decision_close` line in the journal, in file order. */
export function parseDecisionCloses(text: string): DecisionCloseLine[] {
  const out: DecisionCloseLine[] = [];
  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    if (line === "") continue;
    const obj = parseLine(line);
    if (obj === null) continue;
    const dc = asDecisionClose(obj);
    if (dc !== null) out.push(dc);
  }
  return out;
}

/**
 * The journal's very last line, parsed as a `decision_close`, or null
 * when the journal is empty or that line is something else. Every
 * write appends its own line before the fire check that runs right
 * after it (`src/fire/run.ts`), and nothing else writes to the journal
 * in between, so this is how a fire check tells whether *this* round's
 * own trigger was the owner answering a report (P2-N082, criterion 4)
 * — never true on a later round, once some other write has appended
 * its own line after it.
 */
export function lastLineDecisionClose(text: string): DecisionCloseLine | null {
  const lines = text
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "");
  const last = lines[lines.length - 1];
  if (last === undefined) return null;
  const obj = parseLine(last);
  return obj === null ? null : asDecisionClose(obj);
}

/** The timestamp of the node's last task close, or null when none of
 * its tasks has closed: the boundary "since its last close"
 * (fire/decide.ts, design 3, criterion 3) counts fired lines from,
 * and `openTask` (model/loop.ts, P5-N010) counts a preceding fire
 * from the same way. Timestamps are fixed-width ISO-8601 UTC, so
 * lexical order is chronological order. */
export function lastCloseTimestamp(
  state: State,
  nodeId: string,
): string | null {
  let latest: string | null = null;
  for (const task of state.tasks) {
    if (task.node !== nodeId || task.closed === null) continue;
    if (latest === null || task.closed > latest) latest = task.closed;
  }
  return latest;
}

/** Parses every `fired` and `fire-429` line of a journal's text. A
 * line that is not JSON, or JSON missing a field either shape needs,
 * is skipped rather than thrown on: the ledger reads what the service
 * itself wrote, but it is still read as data, not trusted blindly. */
export function parseJournal(text: string): ParsedJournal {
  const fired: FiredLine[] = [];
  const fire429: Fire429Line[] = [];
  const firedSession: FiredSessionLine[] = [];
  const fireNoSession: FireNoSessionLine[] = [];
  const mergeWatchOpens: MergeWatchLine[] = [];
  const mergeWatchCloses: MergeWatchCloseLine[] = [];
  const previewReserved: PreviewReservedLine[] = [];
  const previewReleased: PreviewReleasedLine[] = [];
  const deploymentWaitOpens: DeploymentWaitLine[] = [];
  const deploymentWaitCloses: DeploymentWaitClearedLine[] = [];
  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    if (line === "") continue;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      continue;
    }
    if (typeof value !== "object" || value === null) continue;
    const obj = value as Record<string, unknown>;
    if (
      obj.event === "fired" &&
      isString(obj.ts) &&
      isString(obj.node) &&
      isString(obj.step) &&
      isString(obj.task)
    ) {
      fired.push({
        ts: obj.ts,
        node: obj.node,
        step: obj.step,
        task: obj.task,
        session: isString(obj.session) ? obj.session : null,
        offeredForSeconds:
          typeof obj.offeredForSeconds === "number"
            ? obj.offeredForSeconds
            : undefined,
      });
    } else if (
      obj.event === "fire-429" &&
      isString(obj.ts) &&
      isString(obj.task) &&
      isString(obj.retryAfter)
    ) {
      fire429.push({ ts: obj.ts, task: obj.task, retryAfter: obj.retryAfter });
    } else if (
      obj.event === "fired-session" &&
      isString(obj.ts) &&
      isString(obj.node) &&
      isString(obj.step) &&
      isString(obj.task) &&
      isString(obj.sessionId) &&
      isString(obj.sessionUrl)
    ) {
      firedSession.push({
        ts: obj.ts,
        node: obj.node,
        step: obj.step,
        task: obj.task,
        sessionId: obj.sessionId,
        sessionUrl: obj.sessionUrl,
      });
    } else if (
      obj.event === "fire-no-session" &&
      isString(obj.ts) &&
      isString(obj.node) &&
      isString(obj.step) &&
      isString(obj.task) &&
      (obj.reason === "call-failed" ||
        obj.reason === "no-session-id" ||
        obj.reason === "session-unconfirmed") &&
      (obj.status === null || typeof obj.status === "number") &&
      isString(obj.detail)
    ) {
      fireNoSession.push({
        ts: obj.ts,
        node: obj.node,
        step: obj.step,
        task: obj.task,
        reason: obj.reason,
        status: obj.status,
        detail: obj.detail,
      });
    } else if (
      obj.event === "merge-watch" &&
      isString(obj.ts) &&
      isString(obj.repository) &&
      isString(obj.sha) &&
      isString(obj.pr) &&
      isString(obj.node)
    ) {
      mergeWatchOpens.push({
        ts: obj.ts,
        repository: obj.repository,
        sha: obj.sha,
        pr: obj.pr,
        node: obj.node,
        task: isString(obj.task) ? obj.task : null,
        session: isString(obj.session) ? obj.session : null,
      });
    } else if (
      isMergeWatchClosingEvent(obj.event) &&
      isString(obj.ts) &&
      isString(obj.repository) &&
      isString(obj.sha)
    ) {
      mergeWatchCloses.push({
        ts: obj.ts,
        event: obj.event,
        repository: obj.repository,
        sha: obj.sha,
        ...(isString(obj.decision) ? { decision: obj.decision } : {}),
        ...(obj.reason === "running" || obj.reason === "count"
          ? { reason: obj.reason }
          : {}),
        ...(isFailingList(obj.failing) ? { failing: obj.failing } : {}),
      });
    } else if (
      obj.event === "preview-reserved" &&
      isString(obj.ts) &&
      isString(obj.repository) &&
      isString(obj.pr) &&
      isString(obj.node) &&
      isString(obj.task)
    ) {
      previewReserved.push({
        ts: obj.ts,
        repository: obj.repository,
        pr: obj.pr,
        node: obj.node,
        task: obj.task,
        session: isString(obj.session) ? obj.session : null,
      });
    } else if (
      obj.event === "preview-released" &&
      isString(obj.ts) &&
      isString(obj.repository) &&
      isString(obj.task)
    ) {
      previewReleased.push({
        ts: obj.ts,
        repository: obj.repository,
        task: obj.task,
      });
    } else if (
      obj.event === "deployment-wait" &&
      isString(obj.ts) &&
      isString(obj.repository) &&
      isString(obj.runId) &&
      isString(obj.workflow) &&
      isString(obj.environment) &&
      isString(obj.sha) &&
      isString(obj.url)
    ) {
      deploymentWaitOpens.push({
        ts: obj.ts,
        repository: obj.repository,
        runId: obj.runId,
        workflow: obj.workflow,
        environment: obj.environment,
        sha: obj.sha,
        url: obj.url,
      });
    } else if (
      obj.event === "deployment-wait-cleared" &&
      isString(obj.ts) &&
      isString(obj.repository) &&
      isString(obj.runId)
    ) {
      deploymentWaitCloses.push({
        ts: obj.ts,
        repository: obj.repository,
        runId: obj.runId,
        status: isString(obj.status) ? obj.status : null,
        conclusion: isString(obj.conclusion) ? obj.conclusion : null,
      });
    }
  }
  return {
    fired,
    fire429,
    firedSession,
    fireNoSession,
    mergeWatchOpens,
    mergeWatchCloses,
    previewReserved,
    previewReleased,
    deploymentWaitOpens,
    deploymentWaitCloses,
  };
}

/** The latest `state-written` line's timestamp for each node named at
 * its top level (`src/model/store.ts`'s `write`, `event.node`): the
 * quiet condition's own notion of "written" (P5-N044, `src/watch/
 * decide.ts`'s `quietWatchesToFire`) — a node_update, a task open or
 * close, a decision open or close on it, but never a watch-tier line
 * (mailbox-registered, watch-set, watch-fired, …), which carries no
 * `state-written` event and so is invisible here, matching "nothing
 * is written on the node" (specification, "The five conditions"). */
export function lastStateWriteTimestamps(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    if (line === "") continue;
    const obj = parseLine(line);
    if (obj === null) continue;
    if (
      obj.event !== "state-written" ||
      !isString(obj.ts) ||
      !isString(obj.node)
    ) {
      continue;
    }
    const current = out.get(obj.node);
    if (current === undefined || obj.ts > current) out.set(obj.node, obj.ts);
  }
  return out;
}

/** The latest `state-written` line's timestamp for each task named at
 * its top level (same line, `event.task` — P2-N211, criterion 1): a
 * task, node or decision write made under an open task. Mirrors
 * `lastStateWriteTimestamps` above, keyed by task rather than node —
 * the "quiet task" condition's own notion of "written", read over the
 * whole journal (never just one write's diff, since nothing is
 * written while a task sits quiet). A task with no `state-written`
 * line naming it yet (nothing written since `task_open` itself) is
 * absent here; the caller falls back to the task's own `opened`. */
export function lastStateWriteTimestampsByTask(
  text: string,
): Map<string, string> {
  const out = new Map<string, string>();
  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    if (line === "") continue;
    const obj = parseLine(line);
    if (obj === null) continue;
    if (
      obj.event !== "state-written" ||
      !isString(obj.ts) ||
      !isString(obj.task)
    ) {
      continue;
    }
    const current = out.get(obj.task);
    if (current === undefined || obj.ts > current) out.set(obj.task, obj.ts);
  }
  return out;
}

/** Every `state-written` line whose `note` begins `task_open `
 * (`src/model/loop.ts`'s `openTask`, whose event already carries
 * `task`, `node` and `session` at the top level — F1), skipping every
 * other line. */
export function parseTaskOpens(text: string): TaskOpenLine[] {
  const out: TaskOpenLine[] = [];
  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    if (line === "") continue;
    const obj = parseLine(line);
    if (obj === null) continue;
    if (
      obj.event !== "state-written" ||
      !isString(obj.ts) ||
      !isString(obj.task) ||
      !isString(obj.node) ||
      !isString(obj.note) ||
      !obj.note.startsWith("task_open ")
    ) {
      continue;
    }
    out.push({
      ts: obj.ts,
      task: obj.task,
      node: obj.node,
      session: isString(obj.session) ? obj.session : null,
    });
  }
  return out;
}

const SESSION_BODY = /^[A-Za-z0-9]{16,}$/;

/** The text after a session identifier's last `_` (the whole string
 * when it carries none, which is how a bare body normalises the same
 * way as a prefixed one), when it matches `SESSION_BODY`; null
 * otherwise — a label such as `scheduled-implementer-P2-N104` never
 * matches, since it carries no run of 16 or more letters and digits
 * alone. */
export function sessionBody(id: string): string | null {
  const body = id.slice(id.lastIndexOf("_") + 1);
  return SESSION_BODY.test(body) ? body : null;
}

/** The latest `fired-session` line whose session body equals the
 * caller's own, within `FIRED_FOR_WINDOW_HOURS` of `now`; null when
 * there is none, when `session` is absent, or when either session's
 * body does not parse. */
export function matchFiredFor(
  firedSession: readonly FiredSessionLine[],
  session: string | undefined,
  now: Date,
): FiredSessionLine | null {
  if (session === undefined) return null;
  const callerBody = sessionBody(session);
  if (callerBody === null) return null;
  const windowStart = new Date(
    now.getTime() - FIRED_FOR_WINDOW_HOURS * 3600_000,
  ).toISOString();
  let latest: FiredSessionLine | null = null;
  for (const line of firedSession) {
    if (line.ts <= windowStart) continue;
    if (sessionBody(line.sessionId) !== callerBody) continue;
    if (latest === null || line.ts > latest.ts) latest = line;
  }
  return latest;
}

/** The `fired` lines (keyed `ts|node|step|task`, tying each to its
 * `fired-session` line) whose session went on to open a task on any
 * node (design 3): a fire a bare-attempt count should not count. */
export function answeredFires(
  firedSession: readonly FiredSessionLine[],
  taskOpens: readonly TaskOpenLine[],
): Set<string> {
  const openedBodies: { ts: string; body: string }[] = [];
  for (const t of taskOpens) {
    if (t.session === null) continue;
    const body = sessionBody(t.session);
    if (body !== null) openedBodies.push({ ts: t.ts, body });
  }
  const answered = new Set<string>();
  for (const fs of firedSession) {
    const body = sessionBody(fs.sessionId);
    if (body === null) continue;
    const claimed = openedBodies.some((o) => o.body === body && o.ts >= fs.ts);
    if (claimed) answered.add(`${fs.ts}|${fs.node}|${fs.step}|${fs.task}`);
  }
  return answered;
}

/** What the latest `fired` line for a node and step answered (node
 * P5-N100, criterion 3): the view's own panel reads this to show,
 * beside a currently offered step, when the service fired it and
 * either the session it started or that none started — never more
 * than the one latest attempt, since an earlier one's outcome is
 * history once a later `fired` line stands for the same node and
 * step. */
export interface FireOutcome {
  readonly ts: string;
  readonly task: string;
  readonly session: { readonly id: string; readonly url: string } | null;
  readonly noSession: {
    readonly reason: "call-failed" | "no-session-id" | "session-unconfirmed";
    readonly status: number | null;
    readonly detail: string;
  } | null;
}

/** The latest fire for `node` and `step`, with whatever its own call
 * answered, tied to it by matching `ts`, `node`, `step` and `task` the
 * same way `FiredSessionLine` and `FireNoSessionLine` already are;
 * null once no `fired` line names this node and step at all, or
 * neither a session nor a no-session line was ever written for it
 * (the call is presumably still in flight). */
export function latestFireFor(
  journal: ParsedJournal,
  node: string,
  step: string,
): FireOutcome | null {
  const fires = journal.fired.filter((f) => f.node === node && f.step === step);
  let latest: FiredLine | undefined;
  for (const f of fires) {
    if (latest === undefined || f.ts > latest.ts) latest = f;
  }
  if (latest === undefined) return null;
  const matches = (f: {
    ts: string;
    node: string;
    step: string;
    task: string;
  }) =>
    f.ts === latest!.ts &&
    f.node === latest!.node &&
    f.step === latest!.step &&
    f.task === latest!.task;
  const session = journal.firedSession.find(matches);
  if (session) {
    return {
      ts: latest.ts,
      task: latest.task,
      session: { id: session.sessionId, url: session.sessionUrl },
      noSession: null,
    };
  }
  const noSession = journal.fireNoSession.find(matches);
  if (noSession) {
    return {
      ts: latest.ts,
      task: latest.task,
      session: null,
      noSession: {
        reason: noSession.reason,
        status: noSession.status,
        detail: noSession.detail,
      },
    };
  }
  return null;
}

/** The task number of a `Tnnn` identifier, for the tie-break
 * "ties on `ts` go to the lower task number" (section 1). */
function taskNumber(id: string): number {
  return Number(id.slice(1));
}

/**
 * `repository`'s current preview reservation (specification, section
 * 1; F1): the earliest `preview-reserved` line for it that no
 * `preview-released` line at or after its own `ts` releases, and
 * whose task is still open — `openTasks` names every open task's
 * identifier, read from the state alongside the journal. Ties on
 * `ts` go to the lower task number. `null` when the stack is free:
 * no such line, or every one was released or its task closed.
 */
export function activePreviewReservation(
  reserved: readonly PreviewReservedLine[],
  released: readonly PreviewReleasedLine[],
  repository: string,
  openTasks: ReadonlySet<string>,
): PreviewReservedLine | null {
  let best: PreviewReservedLine | null = null;
  for (const line of reserved) {
    if (line.repository !== repository) continue;
    if (!openTasks.has(line.task)) continue;
    const isReleased = released.some(
      (r) =>
        r.repository === repository && r.task === line.task && r.ts >= line.ts,
    );
    if (isReleased) continue;
    if (
      best === null ||
      line.ts < best.ts ||
      (line.ts === best.ts && taskNumber(line.task) < taskNumber(best.task))
    ) {
      best = line;
    }
  }
  return best;
}
