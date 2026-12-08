/**
 * The invariants over a state file (the rebuild plan, "The
 * invariants"). Pure: state in, findings out. `cli.ts` adds the
 * repository checks that need the file system (invariants 8 and 9)
 * through `checkRepository`.
 */

import { existsSync } from "node:fs";
import path from "node:path";

import picomatch from "picomatch";
import type { ZodError } from "zod";

import { sortLineIds } from "./lines.js";
import { lineOf } from "./loop.js";
import { isOrdered, orderSiblingsByDependency } from "./order.js";
import { renderBacklog, renderPlan, renderRegister } from "./render.js";
import {
  IMPROVEMENT_WARN_AT,
  INTERIOR_STAGES,
  OUTCOME_MAX_WORDS,
  SUMMARY_MAX_WORDS,
  TERMINAL_STAGES,
  TITLE_MIN_WORDS,
  stateSchema,
  wordCount,
  type Fence,
  type FenceRole,
  type Node,
  type State,
  type Task,
} from "./schema.js";

export type Severity = "violation" | "warning";

export interface Finding {
  severity: Severity;
  /** The invariant's number, 1 to 10, as the plan lists them. */
  invariant: number;
  /** The node, task or decision identifier, when one applies. */
  subject: string | null;
  message: string;
}

/** What a node not `done` and not `parked` is, exactly one of
 * (invariant 5). The order below is the precedence. */
export type NodeClass =
  | "gated"
  | "blocked"
  | "in-flight"
  | "in-progress"
  | "waiting"
  | "actionable"
  | "paused"
  | "done"
  | "parked";

export const NODE_CLASS_LABELS: Readonly<Record<NodeClass, string>> = {
  gated: "waiting on the owner",
  blocked: "blocked",
  "in-flight": "in flight",
  "in-progress": "in progress, its children carry the work",
  waiting: "waiting on a dependency",
  actionable: "ready, starts automatically",
  paused: "paused by a hold or a park above",
  done: "done",
  parked: "parked",
};

export function nodesById(state: State): Map<string, Node> {
  return new Map(state.nodes.map((n) => [n.id, n]));
}

export function childrenOf(state: State): Map<string, Node[]> {
  const out = new Map<string, Node[]>();
  for (const n of state.nodes) out.set(n.id, []);
  for (const n of state.nodes) {
    if (n.parent !== null && out.has(n.parent)) out.get(n.parent)!.push(n);
  }
  return out;
}

export function openTaskByNode(state: State): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const t of state.tasks) {
    if (t.status !== "open") continue;
    if (!out.has(t.node)) out.set(t.node, []);
    out.get(t.node)!.push(t.id);
  }
  return out;
}

export function classifyNode(
  node: Node,
  byId: Map<string, Node>,
  openTasks: Map<string, string[]>,
): NodeClass {
  if (node.stage === "done") return "done";
  if (node.stage === "parked") return "parked";
  // A hold or a park above comes first (owner, 2026-11-16): a node
  // gated or blocked under a paused line asks nothing of anyone until
  // the line resumes, and showing it as waiting on the owner sent the
  // owner to a question that was not being asked. A task already open
  // on the node is still shown as what it is.
  const inFlight = (openTasks.get(node.id) ?? []).length > 0;
  const paused = pausedBy(node, byId) !== undefined;
  if (paused && !inFlight) return "paused";
  if (node.hold?.kind === "gated") return "gated";
  if (node.hold?.kind === "blocked") return "blocked";
  if (inFlight) return "in-flight";
  if (node.stage === "broken-down") return "in-progress";
  if (node.stage === "verifying") {
    // The check node carries the work; a failed check node hands the
    // node back for rework, which starts automatically. A check node
    // held `gated` — a parked decision or an owner-approves merge
    // rule deferring the done move — is the owner's to answer, not
    // in-progress work (F5, P6-N008 criterion 12; P6-N010).
    const checkChildren = [...byId.values()].filter(
      (c) => c.parent === node.id && c.kind === "check" && c.stage !== "done",
    );
    if (checkChildren.some((c) => c.hold?.kind === "gated")) return "gated";
    const failed = checkChildren.some((c) => c.hold?.kind === "blocked");
    if (!failed) return "in-progress";
  }
  // A start the owner must approve needs the owner whatever else the
  // node waits on: checked before the dependency, not after, so it is
  // never hidden behind "waiting" (the owner's fault report of
  // 2026-12-03, P5-N085).
  if (node.start === "approve") return "gated";
  if (node.after.some((d) => byId.get(d)?.stage !== "done")) return "waiting";
  return "actionable";
}

/** The nearest ancestor that stops a node's subtree: one that is
 * parked or carries a hold. A hold or a park on a parent pauses
 * everything below it (owner, 2026-11-11). */
export function pausedBy(
  node: Node,
  byId: Map<string, Node>,
): Node | undefined {
  let p = node.parent === null ? undefined : byId.get(node.parent);
  const seen = new Set<string>();
  while (p && !seen.has(p.id)) {
    if (p.stage === "parked" || p.hold !== null) return p;
    seen.add(p.id);
    p = p.parent === null ? undefined : byId.get(p.parent);
  }
  return undefined;
}

/** Why a node waits on the owner: its hold's reason; its own gated
 * check child's hold reason, when `byId` is given and the node
 * itself carries none (F5: a `verifying` node's deferred done move
 * holds the check child, not the node); or, for a ready node that
 * needs a go-ahead, that its start needs approval. */
export function attentionReason(node: Node, byId?: Map<string, Node>): string {
  if (node.hold) return node.hold.reason;
  if (byId) {
    const gatedCheck = [...byId.values()].find(
      (c) =>
        c.parent === node.id && c.kind === "check" && c.hold?.kind === "gated",
    );
    if (gatedCheck?.hold) return gatedCheck.hold.reason;
  }
  return "start needs the owner's approval";
}

/** A check node is hidden unless it failed (a hold) or is in flight
 * (an open task); its own page and its parent's page always show it
 * (the rebuild plan, "The check node"). */
export function isHiddenCheck(
  node: Node,
  openTasks: Map<string, string[]>,
): boolean {
  return (
    node.kind === "check" &&
    node.hold === null &&
    (openTasks.get(node.id) ?? []).length === 0
  );
}

/** The nodes a plan rendering shows: every work node, and the check
 * nodes that are not hidden. */
export function shownNodes(state: State): Node[] {
  const open = openTaskByNode(state);
  return state.nodes.filter((n) => !isHiddenCheck(n, open));
}

/** Where a node's verification stands, in the plain words node
 * P5-N100 (criterion 1) wants on its row and its panel alike: null
 * when the node has never reached `verifying` at all — it carries no
 * check child yet, which is a different thing from waiting on one. */
export type VerificationStatus = "waiting" | "reviewing" | "failed" | "passed";

export const VERIFICATION_STATUS_LABEL: Readonly<
  Record<VerificationStatus, string>
> = {
  waiting: "waiting for a reviewer",
  reviewing: "being reviewed",
  failed: "failed",
  passed: "passed",
};

/** The hidden check child verification runs on, or undefined before
 * the node has ever reached `verifying`. */
export function checkChildOf(
  node: Node,
  byId: Map<string, Node>,
): Node | undefined {
  return [...byId.values()].find(
    (c) => c.parent === node.id && c.kind === "check",
  );
}

/** The check child's own latest verify task, by opening order, or null
 * once it carries none yet. */
export function latestVerifyTask(check: Node, state: State): Task | null {
  const tasks = state.tasks
    .filter((t) => t.node === check.id && t.step === "verify")
    .sort((a, b) => (a.opened ?? "").localeCompare(b.opened ?? ""));
  return tasks[tasks.length - 1] ?? null;
}

export function verificationStatusOf(
  node: Node,
  state: State,
  byId: Map<string, Node>,
  openTasks: Map<string, string[]>,
): VerificationStatus | null {
  const check = checkChildOf(node, byId);
  if (!check) return null;
  if ((openTasks.get(check.id) ?? []).length > 0) return "reviewing";
  const latest = latestVerifyTask(check, state);
  if (!latest) return "waiting";
  if (latest.status === "blocked") return "failed";
  if (latest.status === "closed") return "passed";
  return "waiting";
}

export function classifyAll(state: State): Map<string, NodeClass> {
  const byId = nodesById(state);
  const open = openTaskByNode(state);
  return new Map(state.nodes.map((n) => [n.id, classifyNode(n, byId, open)]));
}

/** How long a node carries the quasi-status after finishing (D222): not
 * a stage, derived from a timestamp, gating nothing. */
export const QUASI_STATUS_HOURS = 24;

function closedWithinWindow(closed: string | null, nowMs: number): boolean {
  if (closed === null) return false;
  const closedMs = Date.parse(closed);
  const limitMs = QUASI_STATUS_HOURS * 3600 * 1000;
  return (
    Number.isFinite(closedMs) &&
    nowMs - closedMs >= 0 &&
    nowMs - closedMs <= limitMs
  );
}

/** Whether `node`'s verification — a check child's `verify` task —
 * closed `blocked` within the window: a failed review, sent back for
 * rework with no action from the owner, recorded under the check
 * node rather than `node` itself. */
function verificationRecentlyBlocked(
  node: Node,
  state: State,
  nowMs: number,
): boolean {
  return state.tasks.some((t) => {
    if (
      t.step !== "verify" ||
      t.status !== "blocked" ||
      !closedWithinWindow(t.closed, nowMs)
    ) {
      return false;
    }
    const checkNode = state.nodes.find((c) => c.id === t.node);
    return checkNode?.parent === node.id;
  });
}

/** D222's quasi-status: a node whose own task closed, which itself
 * reached `done`, or whose verification closed `blocked` (a check
 * child's `verify` task, recorded under the check node, not this
 * one), within `QUASI_STATUS_HOURS` of `nowMs`. The `done` date
 * carries no time of day, so it counts as recent for the whole day it
 * names. */
export function recentlyFinished(
  node: Node,
  state: State,
  nowMs: number,
): boolean {
  const recentTaskClose = state.tasks.some(
    (t) => t.node === node.id && closedWithinWindow(t.closed, nowMs),
  );
  if (recentTaskClose) return true;
  if (verificationRecentlyBlocked(node, state, nowMs)) return true;
  if (node.done === null) return false;
  return node.done === new Date(nowMs).toISOString().slice(0, 10);
}

/** D222's quasi-status comes in two strengths (the specification of
 * P5-N003, "Nodes worked on unattended, and rework"): `questioned`
 * for a node whose own task closed `needs-judgment` or `blocked`, or
 * whose verification closed `blocked` and sent it back for rework;
 * `advanced` for one that simply moved on. */
export type QuasiKind = "advanced" | "questioned";

function taskQuestioned(t: Task): boolean {
  return t.status === "needs-judgment" || t.status === "blocked";
}

/** The quasi-status's strength for a node carrying one, or null for a
 * node that does not carry it at all (`recentlyFinished`). */
export function recentlyFinishedKind(
  node: Node,
  state: State,
  nowMs: number,
): QuasiKind | null {
  if (!recentlyFinished(node, state, nowMs)) return null;
  const ownQuestioned = state.tasks.some(
    (t) =>
      t.node === node.id &&
      closedWithinWindow(t.closed, nowMs) &&
      taskQuestioned(t),
  );
  if (ownQuestioned) return "questioned";
  return verificationRecentlyBlocked(node, state, nowMs)
    ? "questioned"
    : "advanced";
}

/** Work nodes whose `done` date falls within the last `days` calendar
 * days of `nowMs` (the highlights panel's progress figures, P5-N052,
 * criterion 3): the date alone decides it, the same field `recentlyFinished`
 * reads for its own coarse (whole-day) case, but generalised to any
 * window of days rather than one fixed quasi-status hour count. Check
 * nodes count in no total, the same convention the view's own summary
 * uses. */
export function nodesFinishedWithinDays(
  state: State,
  nowMs: number,
  days: number,
): number {
  const limitMs = days * 24 * 3600 * 1000;
  return state.nodes.filter((n) => {
    if (n.kind === "check" || n.done === null) return false;
    const doneMs = Date.parse(`${n.done}T00:00:00Z`);
    return (
      Number.isFinite(doneMs) &&
      nowMs - doneMs >= 0 &&
      nowMs - doneMs <= limitMs
    );
  }).length;
}

/** Tasks whose `closed` timestamp falls within the last `days` days of
 * `nowMs` (the progress strip, P5-N066, criterion 2): any closing
 * status counts, since a non-null `closed` means the task is no
 * longer open, whatever it closed as. */
export function tasksClosedWithinDays(
  state: State,
  nowMs: number,
  days: number,
): number {
  const limitMs = days * 24 * 3600 * 1000;
  return state.tasks.filter((t) => {
    if (t.closed === null) return false;
    const closedMs = Date.parse(t.closed);
    return (
      Number.isFinite(closedMs) &&
      nowMs - closedMs >= 0 &&
      nowMs - closedMs <= limitMs
    );
  }).length;
}

/** Work nodes done against their total, grouped by the `P<n>` prefix
 * of the identifier (the progress strip, P5-N066, criterion 1, "Where
 * each figure comes from": "the same, grouped by the `P<n>` prefix of
 * the identifier"), ordered by `sortLineIds` against `state.lineOrder`
 * — the same order the tree and `docs/plan.md` show (P5-N099,
 * criterion 5). Check nodes count in no total, the same convention
 * the view's own summary uses. */
export interface LineProgress {
  line: string;
  done: number;
  total: number;
}

export function nodesDoneByLine(
  state: State,
  classes: Map<string, NodeClass>,
): LineProgress[] {
  const byLine = new Map<string, { done: number; total: number }>();
  for (const n of state.nodes) {
    if (n.kind === "check") continue;
    const m = /^P(\d+)-/.exec(n.id);
    if (!m) continue;
    const line = `P${m[1]}`;
    const entry = byLine.get(line) ?? { done: 0, total: 0 };
    entry.total += 1;
    if (classes.get(n.id) === "done") entry.done += 1;
    byLine.set(line, entry);
  }
  return sortLineIds([...byLine.keys()], state.lineOrder).map((line) => ({
    line,
    ...byLine.get(line)!,
  }));
}

/** Work nodes' `done` dates, bucketed by calendar day, the `days`
 * days up to and including the day `nowMs` falls in (the progress
 * strip, P5-N066, criterion 3), oldest first. A node with no `done`
 * date is in no bucket: the chart's caller says so, since the dates
 * the service did not yet record are not zero, they are unknown. */
export function nodesDonePerDay(
  state: State,
  nowMs: number,
  days: number,
): number[] {
  const counts = new Map<string, number>();
  for (const n of state.nodes) {
    if (n.kind === "check" || n.done === null) continue;
    counts.set(n.done, (counts.get(n.done) ?? 0) + 1);
  }
  const todayMs = Date.parse(
    `${new Date(nowMs).toISOString().slice(0, 10)}T00:00:00Z`,
  );
  const result: number[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const day = new Date(todayMs - i * 24 * 3600 * 1000)
      .toISOString()
      .slice(0, 10);
    result.push(counts.get(day) ?? 0);
  }
  return result;
}

/** Node identifiers whose observable record differs between two
 * readings of the state file: a new node, or one whose title,
 * outcome, stage, hold, done date, start or dependencies changed, or
 * whose own tasks or open decisions did (the specification of
 * P5-N003, "Nodes worked on unattended, and rework": "the skeleton's
 * changed nodes are marked" against the SHA the owner last had open,
 * D224). Pure, so the view can diff two readings without a second
 * repository read of its own. */
export function changedNodesSince(oldState: State, newState: State): string[] {
  const oldIds = new Set(oldState.nodes.map((n) => n.id));
  const signature = (state: State, id: string): string => {
    const node = state.nodes.find((n) => n.id === id);
    if (!node) return "";
    const tasks = state.tasks
      .filter((t) => t.node === id)
      .map((t) => `${t.id}:${t.status}:${t.closed ?? ""}`)
      .sort()
      .join(",");
    const decisions = state.decisions
      .filter((d) => d.node === id)
      .map((d) => `${d.id}:${d.chosen ?? ""}`)
      .sort()
      .join(",");
    return JSON.stringify({
      title: node.title,
      outcome: node.outcome,
      stage: node.stage,
      hold: node.hold,
      done: node.done,
      start: node.start,
      after: node.after,
      tasks,
      decisions,
    });
  };
  const changed: string[] = [];
  for (const n of newState.nodes) {
    if (
      !oldIds.has(n.id) ||
      signature(oldState, n.id) !== signature(newState, n.id)
    ) {
      changed.push(n.id);
    }
  }
  return changed;
}

/** The options every fence match runs under (docs/specs/
 * p6-n005-fence-in-the-service.md, The matcher). */
const FENCE_MATCH_OPTIONS = {
  dot: true,
  nocase: false,
  nobrace: true,
  noextglob: true,
  noglobstar: false,
  nonegate: true,
} as const;

/** `docs/` becomes `docs/**`, read as written before this expansion
 * (the admission rule reads an entry before it): `picomatch` matches
 * no file path against a pattern ending in `/`. Also the disjointness
 * rule's own first step (the plan, The disjointness rule), on both the
 * fence's entries and the acceptance-check path being judged. */
export function expandTrailingSlash(pattern: string): string {
  return pattern.endsWith("/") ? `${pattern}**` : pattern;
}

/** One fence match: splits a leading `!`, expands a trailing `/`, then
 * calls `picomatch` with the six fixed options. */
export function matchesFencePattern(path: string, pattern: string): boolean {
  const excluding = pattern.startsWith("!");
  const body = excluding ? pattern.slice(1) : pattern;
  return picomatch.isMatch(
    path,
    expandTrailingSlash(body),
    FENCE_MATCH_OPTIONS,
  );
}

/** A root fence's own `patterns`, split into `include` and `exclude`
 * by a leading `!` (the specification, Resolving). */
export function splitFencePatterns(patterns: readonly string[]): {
  include: string[];
  exclude: string[];
} {
  const include: string[] = [];
  const exclude: string[] = [];
  for (const p of patterns) {
    if (p.startsWith("!")) exclude.push(p.slice(1));
    else include.push(p);
  }
  return { include, exclude };
}

export interface ResolvedFence {
  include: string[];
  exclude: string[];
  /** `null` means every role. */
  roles: FenceRole[] | null;
}

/** The chain of `derivesFrom` from `name` to its root, nearest first,
 * or `null` on an unknown name or a cycle (the invariant: every chain
 * of `derivesFrom` reaches a root fence, with no cycle). */
export function fenceChain(state: State, name: string): string[] | null {
  const chain: string[] = [];
  const seen = new Set<string>();
  let current: string | undefined = name;
  while (current !== undefined) {
    if (seen.has(current)) return null;
    seen.add(current);
    chain.push(current);
    const fence: Fence | undefined = state.fences?.[current];
    if (!fence) return null;
    current = fence.derivesFrom === null ? undefined : fence.derivesFrom;
  }
  return chain;
}

/** A fence resolved to its `include`, `exclude` and `roles`, recursing
 * to a root (the specification, Resolving and Role names); `null` on
 * an unknown name or a `derivesFrom` cycle, which `fenceChain` already
 * finds and reports on its own (invariant 3), so this need not repeat
 * the finding. */
export function resolveFencePure(
  state: State,
  name: string,
): ResolvedFence | null {
  const chain = fenceChain(state, name);
  if (chain === null) return null;
  // The chain is nearest-first; resolve from the root outward, each
  // step narrowing the one before it.
  let resolved: ResolvedFence | undefined;
  for (const id of [...chain].reverse()) {
    const fence = state.fences![id]!;
    if (fence.derivesFrom === null) {
      const { include, exclude } = splitFencePatterns(fence.patterns);
      resolved = { include, exclude, roles: fence.roles ?? null };
    } else {
      const parent = resolved!;
      resolved = {
        include: fence.select ?? parent.include,
        exclude: [...parent.exclude, ...(fence.exclude ?? [])],
        roles: fence.roles ?? parent.roles,
      };
    }
  }
  return resolved!;
}

/** A pattern segment (between `/`) with no `*` and no `?` (the plan,
 * The disjointness rule). */
function isLiteralSegment(segment: string): boolean {
  return !segment.includes("*") && !segment.includes("?");
}

/** Case 1 of the disjointness rule: whether a fence's resolved
 * exclusion entry `exclusion` (already trailing-slash-expanded) covers
 * every path `a` (also expanded) can match — character-identical, or
 * literal in every segment up to a trailing `/**`, whose directory
 * part is a prefix of `a`. */
function exclusionCovers(exclusion: string, a: string): boolean {
  if (exclusion === a) return true;
  if (!exclusion.endsWith("/**")) return false;
  const dir = exclusion.slice(0, -2); // "docs/**" -> "docs/"
  const dirSegments = dir.slice(0, -1).split("/");
  if (!dirSegments.every(isLiteralSegment)) return false;
  return a.startsWith(dir);
}

/** Case 2 of the disjointness rule: whether `a` and a fence's resolved
 * include entry `include` (both trailing-slash-expanded) diverge — at
 * some shared segment position both are literal and differ, with no
 * `**` segment at an earlier position in either. Two divergent
 * patterns can match no common path. */
function patternsDiverge(a: string, include: string): boolean {
  const segA = a.split("/");
  const segI = include.split("/");
  const n = Math.min(segA.length, segI.length);
  let globBeforeA = false;
  let globBeforeI = false;
  for (let k = 0; k < n; k += 1) {
    if (
      !globBeforeA &&
      !globBeforeI &&
      isLiteralSegment(segA[k]!) &&
      isLiteralSegment(segI[k]!) &&
      segA[k] !== segI[k]
    ) {
      return true;
    }
    if (segA[k] === "**") globBeforeA = true;
    if (segI[k] === "**") globBeforeI = true;
  }
  return false;
}

export interface DisjointnessFailure {
  path: string;
  /** The include entry `path` fails to diverge from (case 2); case 1
   * (an exclusion covering it) failed too, or this would not be
   * reported at all. */
  fenceEntry: string;
}

/** The disjointness rule (docs/plans/
 * p6-n006-acceptance-check-on-a-node.md, The disjointness rule):
 * whether `path`, one entry of a node's `acceptanceCheck.paths`, is
 * **provably disjoint** from its resolved fence — covered by an
 * exclusion (case 1), or divergent from every include entry (case 2).
 * `null` when it is; otherwise the include entry case 2 failed on,
 * naming what to refuse with (the path, the fence entry and that case
 * 1 found no covering exclusion either). */
export function disjointnessFailure(
  path: string,
  resolved: ResolvedFence,
): DisjointnessFailure | null {
  const a = expandTrailingSlash(path);
  const excluded = resolved.exclude.some((e) =>
    exclusionCovers(expandTrailingSlash(e), a),
  );
  if (excluded) return null;
  const failing = resolved.include.find(
    (i) => !patternsDiverge(a, expandTrailingSlash(i)),
  );
  return failing === undefined ? null : { path, fenceEntry: failing };
}

/** Why a derived fence's `select` entry is not admitted under its
 * parent's resolved `include`, or `null` when it is (the
 * specification, The admission rule): identical to a parent include
 * entry, or beneath a literal directory entry of the parent's — read
 * from the records alone, never by judging two glob patterns against
 * each other. */
export function fenceAdmissionProblem(
  entry: string,
  parentInclude: readonly string[],
): string | null {
  if (parentInclude.includes(entry)) return null;
  if (!entry.includes("*") && !entry.includes("?")) {
    const beneath = parentInclude.some(
      (i) =>
        !i.includes("*") &&
        !i.includes("?") &&
        i.endsWith("/") &&
        entry.startsWith(i),
    );
    if (beneath) return null;
  }
  return (
    `${entry} is not admitted: not identical to an include entry of its ` +
    `parent, and not beneath a literal directory entry of its parent`
  );
}

function zodFindings(error: ZodError): Finding[] {
  return error.issues.map((issue) => ({
    severity: "violation" as const,
    invariant: 1,
    subject: null,
    message: `${issue.path.join(".") || "(root)"}: ${issue.message}`,
  }));
}

/** Invariants 1 to 7: everything decidable from the file alone. Takes
 * the parsed JSON value so that a file that fails the schema still
 * reports what failed. */
export function checkState(value: unknown): {
  state: State | null;
  findings: Finding[];
} {
  const parsed = stateSchema.safeParse(value);
  if (!parsed.success) {
    return { state: null, findings: zodFindings(parsed.error) };
  }
  const state = parsed.data;
  const findings: Finding[] = [];
  const find = (
    severity: Severity,
    invariant: number,
    subject: string | null,
    message: string,
  ): void => {
    findings.push({ severity, invariant, subject, message });
  };

  // 1. Unique identifiers.
  for (const [kind, ids] of [
    ["node", state.nodes.map((n) => n.id)],
    ["task", state.tasks.map((t) => t.id)],
    ["decision", state.decisions.map((d) => d.id)],
  ] as const) {
    const seen = new Set<string>();
    for (const id of ids) {
      if (seen.has(id))
        find("violation", 1, id, `duplicate ${kind} identifier ${id}`);
      seen.add(id);
    }
  }

  const byId = nodesById(state);
  const children = childrenOf(state);

  // 2. Parents and dependencies exist; no cycles.
  for (const n of state.nodes) {
    if (n.parent !== null && !byId.has(n.parent)) {
      find("violation", 2, n.id, `parent ${n.parent} is not a node`);
    }
    if (n.parent === n.id)
      find("violation", 2, n.id, "a node is its own parent");
    for (const d of n.after) {
      if (!byId.has(d)) find("violation", 2, n.id, `after ${d}: not a node`);
      if (d === n.id) find("violation", 2, n.id, "a node waits for itself");
    }
  }
  for (const cycle of findCycles(state.nodes, (n) => n.after, byId)) {
    find(
      "violation",
      2,
      cycle[0] ?? null,
      `dependency cycle: ${cycle.join(" -> ")}`,
    );
  }
  for (const cycle of findCycles(
    state.nodes,
    (n) => (n.parent === null ? [] : [n.parent]),
    byId,
  )) {
    find(
      "violation",
      2,
      cycle[0] ?? null,
      `parent cycle: ${cycle.join(" -> ")}`,
    );
  }

  // 3. A node with children holds an interior stage; a child never runs
  // ahead of a parent that is not yet specified.
  for (const n of state.nodes) {
    const kids = children.get(n.id) ?? [];
    if (kids.length > 0 && !INTERIOR_STAGES.has(n.stage)) {
      find(
        "violation",
        3,
        n.id,
        `has ${kids.length} child node(s) but stage is ${n.stage}; a node with children is broken-down, verifying, done or parked`,
      );
    }
    if (n.parent !== null) {
      const parent = byId.get(n.parent);
      if (
        parent &&
        n.stage !== "identified" &&
        !INTERIOR_STAGES.has(parent.stage)
      ) {
        find(
          "violation",
          3,
          n.id,
          `is ${n.stage} under parent ${parent.id}, which is ${parent.stage}`,
        );
      }
    }
  }

  // 4. Titles and outcomes.
  for (const n of state.nodes) {
    const titleWords = wordCount(n.title);
    if (titleWords < TITLE_MIN_WORDS) {
      find(
        "violation",
        4,
        n.id,
        `title has ${titleWords} word(s); at least ${TITLE_MIN_WORDS}`,
      );
    }
    if (/^(?:P\d+-N\d+|child [a-z0-9]+|chunk \d+)$/i.test(n.title.trim())) {
      find(
        "violation",
        4,
        n.id,
        `title "${n.title}" is an identifier, a child letter or a chunk number`,
      );
    }
    // The "<noun phrase>, <past participle>" idiom ("The facts,
    // verified") says what was done to a thing instead of naming the
    // thing; a title is read in its tree, so it names the thing
    // (owner, 2026-11-10).
    if (
      n.title.includes(",") &&
      /\b[a-z]+(?:ed|en|own|ilt|ade|ught)(?:,|\s*$)/i.test(n.title)
    ) {
      find(
        "warning",
        4,
        n.id,
        `title "${n.title}" reads as "<noun phrase>, <verb>"; name the thing instead`,
      );
    }
    if (n.stage !== "identified" && n.stage !== "parked") {
      if (n.outcome === null) {
        find("violation", 4, n.id, `is ${n.stage} and has no outcome sentence`);
      } else if (wordCount(n.outcome) > OUTCOME_MAX_WORDS) {
        find(
          "violation",
          4,
          n.id,
          `outcome has ${wordCount(n.outcome)} words; at most ${OUTCOME_MAX_WORDS}`,
        );
      }
    }
  }

  // 5. Every open node has one class; combinations that hide one
  // another are warnings.
  const open = openTaskByNode(state);
  for (const n of state.nodes) {
    if (TERMINAL_STAGES.has(n.stage)) continue;
    const tasks = open.get(n.id) ?? [];
    if (n.hold && tasks.length > 0) {
      find(
        "warning",
        5,
        n.id,
        `is ${n.hold.kind} and has an open task (${tasks.join(", ")}); the hold decides its class`,
      );
    }
    if (n.stage === "done") continue;
    if (
      n.hold?.kind === "gated" &&
      n.after.some((d) => byId.get(d)?.stage !== "done")
    ) {
      find(
        "warning",
        5,
        n.id,
        "is gated and also waits on a dependency not done",
      );
    }
  }
  for (const n of state.nodes) {
    if (TERMINAL_STAGES.has(n.stage) && n.hold !== null) {
      find(
        "warning",
        5,
        n.id,
        `is ${n.stage} and still carries a ${n.hold.kind} hold`,
      );
    }
  }

  // 6. Tasks.
  for (const t of state.tasks) {
    if (!byId.has(t.node))
      find("violation", 6, t.id, `node ${t.node} is not a node`);
    if (t.status !== "open" && t.closed === null) {
      find("violation", 6, t.id, `is ${t.status} and has no closing time`);
    }
    if (t.status === "open" && t.closed !== null) {
      find("violation", 6, t.id, "is open and has a closing time");
    }
    if (t.opened !== null && t.closed !== null && t.closed < t.opened) {
      find(
        "violation",
        6,
        t.id,
        `closed (${t.closed}) before opened (${t.opened})`,
      );
    }
    if (t.status === "closed" && t.pr === null && t.summary === null) {
      find(
        "warning",
        6,
        t.id,
        "is closed with no pull request and no summary saying why",
      );
    }
    if (t.summary !== null && wordCount(t.summary) > SUMMARY_MAX_WORDS) {
      find(
        "violation",
        6,
        t.id,
        `summary has ${wordCount(t.summary)} words; at most ${SUMMARY_MAX_WORDS}`,
      );
    }
  }
  for (const [node, tasks] of open) {
    if (tasks.length > 1) {
      find(
        "violation",
        6,
        node,
        `has ${tasks.length} open tasks (${tasks.join(", ")}); at most one`,
      );
    }
  }

  // 11. Check nodes (milestone 5): a check node has a parent, and a
  // node at verifying has exactly one check node not done.
  for (const n of state.nodes) {
    if (n.kind === "check" && n.parent === null) {
      find("violation", 11, n.id, "is a check node with no parent");
    }
    if (n.stage === "verifying") {
      const checks = (children.get(n.id) ?? []).filter(
        (c) => c.kind === "check" && c.stage !== "done",
      );
      if (checks.length !== 1) {
        find(
          "violation",
          11,
          n.id,
          `is verifying with ${checks.length} check node(s) not done; exactly one`,
        );
      }
    }
  }

  // 7. Decisions, and their replacement (P2-N129): `replaces` names an
  // existing closed decision, `replacedBy` mirrors it, and no chain of
  // replacement cycles back on itself.
  const byDecisionId = new Map(state.decisions.map((d) => [d.id, d]));
  for (const d of state.decisions) {
    if (d.node !== null && !byId.has(d.node)) {
      find("violation", 7, d.id, `node ${d.node} is not a node`);
    }
    if (d.chosen === null) {
      if (d.default === null)
        find("violation", 7, d.id, "is open and has no default");
      if (d.decided !== null)
        find("violation", 7, d.id, "is open and carries a decision date");
    } else if (d.decided === null) {
      find("violation", 7, d.id, "is closed and has no decision date");
    }
    if (d.replaces) {
      const old = byDecisionId.get(d.replaces);
      if (!old) {
        find(
          "violation",
          7,
          d.id,
          `replaces ${d.replaces}, which is not a decision`,
        );
      } else {
        if (old.chosen === null) {
          find(
            "violation",
            7,
            d.id,
            `replaces ${d.replaces}, which is still open`,
          );
        }
        // The mirror is only complete once this decision itself has
        // closed (`decision_close`, P2-N129): until then, `replaces`
        // is set but the old one's `replacedBy` is not — the
        // replacement has not happened yet.
        if (d.chosen !== null && old.replacedBy !== d.id) {
          find(
            "violation",
            7,
            d.id,
            `replaces ${d.replaces}, but its replacedBy is ${old.replacedBy ?? "unset"}, not ${d.id}`,
          );
        }
      }
    }
    if (d.replacedBy) {
      const by = byDecisionId.get(d.replacedBy);
      if (!by) {
        find(
          "violation",
          7,
          d.id,
          `replacedBy ${d.replacedBy}, which is not a decision`,
        );
      } else if (by.replaces !== d.id) {
        find(
          "violation",
          7,
          d.id,
          `replacedBy ${d.replacedBy}, but its replaces is ${by.replaces ?? "unset"}, not ${d.id}`,
        );
      }
    }
  }
  for (const cycle of findCycles(
    state.decisions,
    (d) => (d.replaces ? [d.replaces] : []),
    byDecisionId,
  )) {
    find(
      "violation",
      7,
      cycle[0] ?? null,
      `replacement cycle: ${cycle.join(" -> ")}`,
    );
  }

  // 12. Every node's `fence` names a key of `fences` (P6-N005, child
  // A2, D442: left for this child to add alongside the node field).
  for (const n of state.nodes) {
    if (
      n.fence !== undefined &&
      n.fence !== null &&
      !(n.fence in (state.fences ?? {}))
    ) {
      find("violation", 12, n.id, `fence ${n.fence} is not a fence`);
    }
  }

  // 13-15. Named fences (P6-N005, child A1).
  for (const [fenceId, fence] of Object.entries(state.fences ?? {})) {
    if (fence.derivesFrom === null) continue;
    if (!(fence.derivesFrom in (state.fences ?? {}))) {
      find(
        "violation",
        13,
        fenceId,
        `derivesFrom ${fence.derivesFrom} is not a fence`,
      );
      continue;
    }
    const chain = fenceChain(state, fenceId);
    if (chain === null) {
      find(
        "violation",
        14,
        fenceId,
        "its derivesFrom chain does not reach a root fence without a cycle",
      );
      continue;
    }
    const parent = resolveFencePure(state, fence.derivesFrom);
    if (parent === null) continue;
    for (const entry of fence.select ?? []) {
      const problem = fenceAdmissionProblem(entry, parent.include);
      if (problem !== null) find("violation", 15, fenceId, problem);
    }
    if (fence.roles !== undefined && parent.roles !== null) {
      const extra = fence.roles.filter((r) => !parent.roles!.includes(r));
      if (extra.length > 0) {
        find(
          "violation",
          15,
          fenceId,
          `roles ${extra.join(", ")} is not a subset of its parent's roles (${parent.roles.join(", ")})`,
        );
      }
    }
  }

  // 16. Where a node has both a fence and an acceptance check, every
  // acceptance-check path is provably disjoint from the fence (P6-N006,
  // child A1).
  for (const n of state.nodes) {
    const acceptanceCheck = n.acceptanceCheck ?? null;
    if ((n.fence ?? null) === null || acceptanceCheck === null) continue;
    const resolved = resolveFencePure(state, n.fence!);
    if (resolved === null) continue; // invariants 13-14 already report this
    for (const p of acceptanceCheck.paths) {
      const failure = disjointnessFailure(p, resolved);
      if (failure !== null) {
        find(
          "violation",
          16,
          n.id,
          `acceptance-check path ${failure.path} is not provably disjoint from fence ${n.fence}'s entry ${failure.fenceEntry}`,
        );
      }
    }
  }

  // 17. Plan lines (P5-N099): a line with at least one node and no
  // entry, and an entry whose line has no node, are each a warning,
  // never an error — a left-over or a not-yet-named line never wedges
  // the file.
  {
    const linesWithNodes = new Set(state.nodes.map((n) => lineOf(n.id)));
    for (const l of linesWithNodes) {
      if (state.lines?.[l] === undefined) {
        find("warning", 17, l, `line ${l} has a node and no entry in lines`);
      }
    }
    for (const key of Object.keys(state.lines ?? {})) {
      if (!linesWithNodes.has(key)) {
        find(
          "warning",
          17,
          key,
          `lines entry ${key} names a line with no node`,
        );
      }
    }
  }

  // 18. The improvement list (P5-N111): at `IMPROVEMENT_WARN_AT` or
  // more open entries the check warns, naming the count — never an
  // error, and no entry is refused for want of room.
  if ((state.improvements?.length ?? 0) >= IMPROVEMENT_WARN_AT) {
    find(
      "warning",
      18,
      null,
      `the improvement list carries ${state.improvements!.length} open entries`,
    );
  }

  // 19. Criteria (docs/specs/p5-n092-criterion-status.md, The field):
  // an id repeated within one node's list is a violation naming the
  // node — not a schema refinement, since a schema failure answers
  // `subject: null` (`zodFindings`), which cannot. The bound of 20
  // entries stays in the schema.
  for (const n of state.nodes) {
    if (!n.criteria) continue;
    const seen = new Set<string>();
    for (const c of n.criteria) {
      if (seen.has(c.id)) {
        find("violation", 19, n.id, `criteria id ${c.id} is repeated`);
        break;
      }
      seen.add(c.id);
    }
  }

  // 10. Siblings follow the siblings they depend on.
  if (!isOrdered(state)) {
    const ordered = orderSiblingsByDependency(state);
    const first = ordered.find((n, i) => state.nodes[i] !== n);
    find(
      "violation",
      10,
      first?.id ?? null,
      "nodes are not in canonical order (siblings after the siblings they depend on); run plan-state render --write",
    );
  }

  return { state, findings };
}

function findCycles<T extends { id: string }>(
  nodes: T[],
  edges: (n: T) => string[],
  byId: Map<string, T>,
): string[][] {
  const WHITE = 0;
  const GREY = 1;
  const BLACK = 2;
  const colour = new Map<string, number>();
  const cycles: string[][] = [];
  const stack: string[] = [];
  const visit = (id: string): void => {
    colour.set(id, GREY);
    stack.push(id);
    const node = byId.get(id);
    for (const next of node ? edges(node) : []) {
      if (!byId.has(next)) continue;
      const c = colour.get(next) ?? WHITE;
      if (c === GREY) {
        const start = stack.indexOf(next);
        cycles.push([...stack.slice(start), next]);
      } else if (c === WHITE) {
        visit(next);
      }
    }
    stack.pop();
    colour.set(id, BLACK);
  };
  for (const n of nodes) {
    if ((colour.get(n.id) ?? WHITE) === WHITE) visit(n.id);
  }
  return cycles;
}

/** The paths a state file names under the repository. */
export const STATE_PATH = "orchestration/state.json";
export const REGISTER_PATH = "docs/plan-register.md";
export const PLAN_PATH = "docs/plan.md";
export const BACKLOG_PATH = "docs/backlog.md";

/** Invariants 8 and 9: documents exist, renderings are current. */
export function checkRepository(
  state: State,
  repoRoot: string,
  read: (relativePath: string) => string | null,
): Finding[] {
  const findings: Finding[] = [];
  for (const n of state.nodes) {
    for (const [label, p] of [
      ["plan", n.docs.plan],
      ["spec", n.docs.spec],
    ] as const) {
      if (p !== null && !existsSync(path.join(repoRoot, p))) {
        findings.push({
          severity: "violation",
          invariant: 8,
          subject: n.id,
          message: `${label} document ${p} does not exist in the repository`,
        });
      }
    }
  }
  for (const [p, render] of [
    [REGISTER_PATH, renderRegister],
    [PLAN_PATH, renderPlan],
    [BACKLOG_PATH, renderBacklog],
  ] as const) {
    const current = read(p);
    const expected = render(state);
    if (current === null) {
      findings.push({
        severity: "violation",
        invariant: 9,
        subject: null,
        message: `${p} is missing; run plan-state render --write`,
      });
    } else if (current !== expected) {
      findings.push({
        severity: "violation",
        invariant: 9,
        subject: null,
        message: `${p} differs from the rendering of ${STATE_PATH}; run plan-state render --write`,
      });
    }
  }
  return findings;
}

export function formatFinding(f: Finding): string {
  const subject = f.subject ? ` ${f.subject}:` : "";
  return `${f.severity.toUpperCase().padEnd(9)} invariant ${f.invariant}${subject} ${f.message}`;
}
