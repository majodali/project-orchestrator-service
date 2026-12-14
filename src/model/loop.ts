/**
 * The task loop (the rebuild plan, "The loop and the close-out"):
 * which step a node offers next, which node `task_next` answers, what
 * the claim records, and what a close moves. The close-out actions
 * are the service's own behaviour, never nodes of the plan (decision
 * 13); verification runs as a hidden check node. Every function here
 * edits the state it is given in place; the store commits the result
 * (src/model/store.ts). The MCP tools (src/stateTools.ts) are a thin
 * layer over this module.
 */

import { childrenOf, nodesById, openTaskByNode, pausedBy } from "./check.js";
import {
  assertAcceptanceCheckDisjoint,
  assertFenceAssignable,
} from "./fences.js";
import { boundAcceptanceOutput } from "./acceptanceOutput.js";
import { requireFlowExists } from "./flows.js";
import {
  renderReviewFile,
  reviewFilePath,
  reviewRoundsOf,
} from "./reviewFile.js";
import {
  lastCloseTimestamp,
  type FiredLine,
  type FiredSessionLine,
} from "../fire/ledger.js";
import {
  tasksPastDeadline,
  TASK_TIME_LIMIT_HOURS,
  type Deadline,
  type LastActivityFrom,
} from "./taskDeadline.js";
import type { TaskLivenessSettings } from "./taskLiveness.js";
import { NotFoundError, type WriteEvent } from "./store.js";
import { parsePullRequestRef } from "../planRegister/pullRequests.js";
import {
  ACCEPTANCE_OUTPUT_MAX_CHARS,
  REPORT_MAX_CHARS,
  SUMMARY_MAX_WORDS,
  TOOL_POINTS,
  type AcceptanceCheck,
  type AcceptanceRecord,
  type CostSource,
  type Decision,
  type FindingEntry,
  type ImprovementAbout,
  type ImprovementEntry,
  type ImprovementFrom,
  type ImprovementPlace,
  type ImprovementSource,
  type LevelBasis,
  type LevelInput,
  type Node,
  type State,
  type Step,
  type Task,
  type TaskStatus,
  type Taken,
  type TestResultEntry,
  type ToolPoint,
  type ToolRunResult,
  type Tools,
  type VerdictEntry,
} from "./schema.js";

export { TASK_TIME_LIMIT_HOURS };

/** The role a step belongs to. */
export const STEP_ROLES: Readonly<Record<Step, string>> = {
  plan: "planner",
  specify: "planner",
  "break down": "planner",
  execute: "implementer",
  verify: "reviewer",
};

/** Why a node offers no step. */
export type Unavailable =
  | { reason: "done" | "parked" | "in-progress" }
  | { reason: "hold"; hold: NonNullable<Node["hold"]> }
  | { reason: "approval" }
  | { reason: "open-task"; task: string }
  | { reason: "open-decision"; decisions: string[] }
  | { reason: "paused"; by: string; how: string }
  | { reason: "dependency"; pending: string[] };

export type Offer =
  | { offered: true; steps: Step[]; role: string }
  | { offered: false; why: Unavailable };

/** The ancestors of a node, nearest first. */
export function ancestorsOf(node: Node, byId: Map<string, Node>): Node[] {
  const out: Node[] = [];
  let p = node.parent === null ? undefined : byId.get(node.parent);
  while (p) {
    out.push(p);
    p = p.parent === null ? undefined : byId.get(p.parent);
  }
  return out;
}

/** The check nodes of a node that are not done. */
export function openCheckNodes(
  node: Node,
  children: Map<string, Node[]>,
): Node[] {
  return (children.get(node.id) ?? []).filter(
    (c) => c.kind === "check" && c.stage !== "done",
  );
}

/** The nearest ancestor or descendant of `nodeId` that already carries
 * a `budget` (docs/process/runs.md): no node may nest under another's
 * run (P6-N010, criterion 6). Checked at write time, by `node_add` and
 * `node_update`, never by the schema: the invariants stay the file's
 * own, and the importer's files keep validating unchanged. */
export function budgetedNeighbor(
  state: State,
  nodeId: string,
): Node | undefined {
  const byId = nodesById(state);
  const node = byId.get(nodeId);
  if (!node) return undefined;
  for (const a of ancestorsOf(node, byId)) {
    if (a.budget !== undefined) return a;
  }
  const children = childrenOf(state);
  const stack = [...(children.get(nodeId) ?? [])];
  while (stack.length > 0) {
    const n = stack.pop()!;
    if (n.budget !== undefined) return n;
    stack.push(...(children.get(n.id) ?? []));
  }
  return undefined;
}

/** A node's own open parked decisions (docs/process/runs.md): a
 * parked decision stops no step (F1), but a `verify` close still
 * defers the node's completion while one stands on it (P6-N010,
 * criteria 3 to 5). */
export function openParkedDecisions(state: State, nodeId: string): Decision[] {
  return state.decisions.filter(
    (d) => d.node === nodeId && d.chosen === null && d.parked === true,
  );
}

/** The two values a node's `mergeRule` or the project's own setting
 * may hold (docs/process/merging.md). */
export type MergeRule = "on-green" | "owner-approves";

const MERGE_RULES: readonly MergeRule[] = ["on-green", "owner-approves"];

/** `orchestration/orchestrator.json`'s own `mergeRule` setting,
 * parsed from its text (P6-N008, "The setting"): absent, or a file
 * that does not exist (`text === null`), means `on-green`; a file
 * that does not parse as JSON, or whose top-level `mergeRule` is
 * anything but the two named values, is refused naming what was
 * found — no read falls back to a default (RU-013, F1). */
export function parseMergeRuleSetting(text: string | null): MergeRule {
  if (text === null) return "on-green";
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw new NotFoundError(
      `orchestration/orchestrator.json is not JSON: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new NotFoundError(
      "orchestration/orchestrator.json is not a JSON object",
    );
  }
  const value = (raw as Record<string, unknown>).mergeRule;
  if (value === undefined) return "on-green";
  if (MERGE_RULES.includes(value as MergeRule)) return value as MergeRule;
  throw new NotFoundError(
    `orchestration/orchestrator.json's mergeRule is ${JSON.stringify(value)}; must be "on-green" or "owner-approves"`,
  );
}

/** The merge rule that actually governs a node (P6-N008, "The
 * effective rule"): the node's own value, else the project's
 * setting, else `on-green`. Pure, so `mutations.ts` and `check.ts`
 * can call it without I/O; a caller that has not read the setting
 * leaves it out, which can only under-report a deferral, never merge
 * one that should have waited. */
export function effectiveMergeRule(node: Node, setting?: MergeRule): MergeRule {
  return node.mergeRule ?? setting ?? "on-green";
}

/** What defers a node's done move and merge, in order: each of its
 * own open parked decisions, then the merge rule when it is
 * `owner-approves` (P6-N008, "deferredCauses"; replaces
 * `openParkedDecisions` at every seam that used to read it alone,
 * F4). Empty when nothing defers it. */
export function deferredCauses(
  state: State,
  node: Node,
  setting?: MergeRule,
): string[] {
  const causes: string[] = [];
  const parked = openParkedDecisions(state, node.id);
  if (parked.length > 0) {
    causes.push(
      `parked decision(s) ${parked.map((d) => d.id).join(", ")} open on ${node.id}`,
    );
  }
  if (effectiveMergeRule(node, setting) === "owner-approves") {
    causes.push(`the merge rule owner-approves on ${node.id}`);
  }
  return causes;
}

/** `deferredCauses`' stable reason text, named so a test and a
 * refusal can both read it (P6-N008, criterion 9). */
export function deferredReason(causes: readonly string[]): string {
  return `held for: ${causes.join("; ")}`;
}

/** The project's own default tools, one list per point (docs/plans/
 * p6-n007-tool-points-on-a-node.md, The field). */
export type ToolsSettings = Readonly<Record<ToolPoint, readonly string[]>>;

export const EMPTY_TOOLS_SETTINGS: ToolsSettings = {
  beforeClose: [],
  atVerify: [],
  afterMerge: [],
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function workflowNamesOrEmpty(value: unknown): readonly string[] {
  if (!Array.isArray(value) || value.length === 0) return [];
  if (!value.every((v) => typeof v === "string" && v.length > 0)) return [];
  return value;
}

/** `orchestration/orchestrator.json`'s own `tools` section (P6-N007,
 * child A1, criterion 5), read the same way `src/fire/settings.ts`,
 * `src/watch/settings.ts`, `src/triager/settings.ts` and
 * `src/measure/settings.ts` read their own sections of the same
 * file: absent, malformed, or wrongly typed all parse to the empty
 * defaults. Never throws: a malformed settings file leaves every
 * point without a project default rather than failing the write that
 * read it. */
export function parseToolsSettings(text: string | null): ToolsSettings {
  if (text === null) return EMPTY_TOOLS_SETTINGS;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return EMPTY_TOOLS_SETTINGS;
  }
  if (!isPlainObject(raw) || !isPlainObject(raw.tools)) {
    return EMPTY_TOOLS_SETTINGS;
  }
  const tools = raw.tools;
  const out: Record<string, readonly string[]> = {};
  for (const point of TOOL_POINTS)
    out[point] = workflowNamesOrEmpty(tools[point]);
  return out as ToolsSettings;
}

/** A tool point's effective list for a node (docs/plans/
 * p6-n007-tool-points-on-a-node.md, The field): the node's own list
 * when it gives that point, else the project's section for it, else
 * empty, point by point — as `effectiveMergeRule` reads the merge
 * rule's own setting. A point the node gives empty takes no project
 * default. Pure, so every seam that starts a tool (A2, A3, A4) calls
 * it with no I/O of its own; a caller that has not read the settings
 * leaves `settings` out and gets only the node's own list. */
export function effectiveTools(
  node: Node,
  point: ToolPoint,
  settings?: ToolsSettings,
): readonly string[] {
  const nodeList = node.tools?.[point];
  if (nodeList !== undefined) return nodeList;
  return settings?.[point] ?? [];
}

/**
 * The check node of a node whose verification failed: a reviewer
 * closed it `blocked`, which holds it `blocked`. A check node held
 * `gated` is a different thing, a question for the owner, and hands
 * nothing back for rework.
 */
export function failedCheckNode(
  node: Node,
  children: Map<string, Node[]>,
): Node | undefined {
  return openCheckNodes(node, children).find((c) => c.hold?.kind === "blocked");
}

/** The steps a node's stage admits, the first being the one the loop
 * takes; none for a stage whose work lies elsewhere. */
export function stepsForStage(
  node: Node,
  children: Map<string, Node[]>,
): Step[] {
  if (node.kind === "check") {
    return node.stage === "specified" && node.hold === null ? ["verify"] : [];
  }
  switch (node.stage) {
    case "identified":
      return ["plan"];
    case "planned":
      return ["specify"];
    case "specified":
      return node.nextStep === "break down"
        ? ["break down"]
        : ["execute", "break down"];
    case "executing":
      return ["execute"];
    case "verifying":
      // Rework, when the check node failed.
      return failedCheckNode(node, children) !== undefined ? ["execute"] : [];
    default:
      return [];
  }
}

/** What the loop offers on a node as the state stands. */
export function offerOn(
  node: Node,
  state: State,
  byId = nodesById(state),
  children = childrenOf(state),
  openTasks = openTaskByNode(state),
): Offer {
  if (node.stage === "done" || node.stage === "parked")
    return { offered: false, why: { reason: node.stage } };
  if (node.hold !== null)
    return { offered: false, why: { reason: "hold", hold: node.hold } };
  const task = (openTasks.get(node.id) ?? [])[0];
  if (task !== undefined)
    return { offered: false, why: { reason: "open-task", task } };
  const decisions = state.decisions
    .filter((d) => d.node === node.id && d.chosen === null && d.parked !== true)
    .map((d) => d.id);
  if (decisions.length > 0)
    return { offered: false, why: { reason: "open-decision", decisions } };
  const above = pausedBy(node, byId);
  if (above !== undefined) {
    return {
      offered: false,
      why: {
        reason: "paused",
        by: above.id,
        how:
          above.stage === "parked"
            ? "parked"
            : `held ${above.hold!.kind}: ${above.hold!.reason}`,
      },
    };
  }
  const pending: string[] = [];
  for (const n of [node, ...ancestorsOf(node, byId)]) {
    for (const d of n.after) {
      if (byId.get(d)?.stage !== "done" && !pending.includes(d))
        pending.push(d);
    }
  }
  if (pending.length > 0)
    return { offered: false, why: { reason: "dependency", pending } };
  if (node.start === "approve")
    return { offered: false, why: { reason: "approval" } };
  const steps = stepsForStage(node, children);
  if (steps.length === 0)
    return { offered: false, why: { reason: "in-progress" } };
  return { offered: true, steps, role: STEP_ROLES[steps[0]!] };
}

/** The repository a node's work is claimed from: its own `repository`,
 * or the project's coordinating repository when it is null (design 3,
 * S3, docs/specs/p2-n026-several-projects.md). */
export function repositoryOf(node: Node, state: State): string {
  return node.repository ?? state.project;
}

/** The repository a step is claimed from and worked in (P2-N071,
 * design 2): the coordinating repository for `plan`, `specify` and
 * `break down`, wherever the node's own work is; the node's own
 * repository, as `repositoryOf` answers, for `execute` and `verify`. */
export function repositoryForStep(
  node: Node,
  step: Step,
  state: State,
): string {
  if (step === "plan" || step === "specify" || step === "break down") {
    return state.project;
  }
  return repositoryOf(node, state);
}

/** Nodes in tree order: each root, then its subtree, in file order. */
export function treeOrdered(state: State): Node[] {
  const children = childrenOf(state);
  const out: Node[] = [];
  const visit = (n: Node): void => {
    out.push(n);
    for (const c of children.get(n.id) ?? []) visit(c);
  };
  for (const n of state.nodes) if (n.parent === null) visit(n);
  return out;
}

export interface Candidate {
  node: Node;
  step: Step;
  steps: Step[];
  role: string;
}

/** The nodes that offer a step, in tree order, for a role when given,
 * and for a repository when given: only candidates whose node
 * resolves to it (design 3, S4). */
export function candidates(
  state: State,
  role?: string,
  repository?: string,
): Candidate[] {
  const byId = nodesById(state);
  const children = childrenOf(state);
  const openTasks = openTaskByNode(state);
  const out: Candidate[] = [];
  for (const node of treeOrdered(state)) {
    const offer = offerOn(node, state, byId, children, openTasks);
    if (!offer.offered) continue;
    // The first step is the one the loop takes; the others are open
    // to a claim that names them (break down instead of execute).
    const first = offer.steps[0]!;
    if (role !== undefined && STEP_ROLES[first] !== role) continue;
    if (
      repository !== undefined &&
      repositoryForStep(node, first, state) !== repository
    ) {
      continue;
    }
    out.push({
      node,
      step: first,
      steps: offer.steps,
      role: STEP_ROLES[first],
    });
  }
  return out;
}

/** One step a node newly offers. */
export interface NewlyOffered {
  readonly node: string;
  readonly step: Step;
}

/**
 * Every (node, step) pair `after` offers that `before` did not, for
 * the same node identifier (P5-N101, child 4, "Offered-step wait";
 * refinement 1): a brand new node counts as offering nothing
 * `before`, since it has no entry there. Called once, centrally, by
 * `store.ts` around every commit — what offers a step can change from
 * any of many writes (a hold lifted, a decision closed, a dependency
 * done, a node added), so this is read off the state itself rather
 * than taught to each one. Pure; the caller writes one `step-offered`
 * journal line per entry answered here.
 */
export function stepsNewlyOffered(before: State, after: State): NewlyOffered[] {
  const beforeById = nodesById(before);
  const beforeChildren = childrenOf(before);
  const beforeOpenTasks = openTaskByNode(before);
  const afterById = nodesById(after);
  const afterChildren = childrenOf(after);
  const afterOpenTasks = openTaskByNode(after);
  const out: NewlyOffered[] = [];
  for (const node of after.nodes) {
    const beforeNode = beforeById.get(node.id);
    const was = beforeNode
      ? offerOn(beforeNode, before, beforeById, beforeChildren, beforeOpenTasks)
      : undefined;
    const wasSteps: ReadonlySet<Step> =
      was !== undefined && was.offered ? new Set(was.steps) : new Set();
    const now = offerOn(node, after, afterById, afterChildren, afterOpenTasks);
    if (!now.offered) continue;
    for (const step of now.steps) {
      if (!wasSteps.has(step)) out.push({ node: node.id, step });
    }
  }
  return out;
}

/** The open tasks past their deadline at `now` (P2-N271, specification
 * §5 and §7): one shared function, so `task_next` and
 * `task_check_quiet` never disagree about which tasks are stale. */
export function staleTasks(
  state: State,
  now: Date,
  lastWriteByTask: ReadonlyMap<string, string>,
  settings: TaskLivenessSettings,
): Task[] {
  const byId = new Map(state.tasks.map((t) => [t.id, t]));
  return tasksPastDeadline(state, now, lastWriteByTask, settings).map((d) =>
    byId.get(d.task)!,
  );
}

/** What a stale close's last activity was, in words, for the
 * improvement entry (specification §7). */
function lastActivityWords(from: LastActivityFrom): string {
  switch (from) {
    case "opened":
      return "task_open";
    case "write":
      return "a state write";
    case "report":
      return "a progress report";
  }
}

/** The improvement entry's own text for one stale close (P2-N271,
 * specification §7), naming the deadline, the estimate it came from
 * and what the last activity was. With `from: "cap"` — disabled, or
 * the cap outrunning the window or an ETA (D653) — this keeps today's
 * opening words exactly, so `test/loop.test.ts`'s own assertion is
 * neither removed nor weakened. */
function staleCloseText(
  task: Task,
  deadline: Deadline,
  closedAt: string,
  settings: TaskLivenessSettings,
): string {
  const head = `${task.id} on ${task.node} (${task.step}) closed stale at ${closedAt}:`;
  if (deadline.from === "cap") {
    return `${head} past its deadline ${deadline.at}, the ${TASK_TIME_LIMIT_HOURS}-hour limit.`;
  }
  const estimateClause =
    deadline.estimateFrom === "node"
      ? `the node's estimate of ${deadline.estimateMinutes} minutes`
      : `the default estimate of ${deadline.estimateMinutes} minutes`;
  const etaClause =
    deadline.from === "eta" ? ", extended by a reported ETA" : "";
  return (
    `${head} past its deadline ${deadline.at}, a ${deadline.windowMinutes}-minute ` +
    `window from ${estimateClause} × ${settings.estimateFactor}${etaClause}, ` +
    `last activity ${deadline.lastActivity} (${lastActivityWords(deadline.lastActivityFrom)}).`
  );
}

/** The refusal a write naming a task, and a `task_close` on one, meet
 * when it is not open (P2-N271, specification §8): on one closed
 * `stale` with its `staleDeadline` recorded, names the deadline it
 * passed and when it was closed, and that its step is offered again
 * on the branch it left — the refusal site reads neither the journal
 * nor the settings, so the close that used the deadline is the only
 * way it can be named here without a second read. */
export function notOpenTaskMessage(task: Task): string {
  if (task.status === "stale" && task.staleDeadline !== undefined) {
    return (
      `task ${task.id} is stale, not open: it passed its deadline ${task.staleDeadline} ` +
      `and was closed ${task.closed}. A write needs an open task; its step is offered ` +
      "again — claim it with task_open, on the branch it left."
    );
  }
  return `task ${task.id} is ${task.status}, not open; a write needs an open task: claim the node with task_open`;
}

/** Closes the stale tasks at `now`; returns their identifiers. Each
 * closing is also one of the service's own symptoms (P5-N113,
 * criterion 6): an entry naming the node, the step and the time it
 * saw, in the same commit as the close itself. Records `staleDeadline`
 * on each task (P2-N271, criterion 2), so the refusal a woken session
 * meets can name the deadline it passed without a second read. */
export function closeStale(
  state: State,
  now: Date,
  timestamp: string,
  lastWriteByTask: ReadonlyMap<string, string>,
  settings: TaskLivenessSettings,
): string[] {
  const ids: string[] = [];
  const byId = new Map(state.tasks.map((t) => [t.id, t]));
  for (const deadline of tasksPastDeadline(
    state,
    now,
    lastWriteByTask,
    settings,
  )) {
    const t = byId.get(deadline.task)!;
    // The summary stays what the task set out to do; the journal event
    // says why it closed.
    t.status = "stale";
    t.closed = timestamp;
    t.staleDeadline = deadline.at;
    ids.push(t.id);
    addImprovementEntry(
      state,
      {
        place: { node: t.node },
        text: staleCloseText(t, deadline, timestamp, settings),
        source: "service",
        session: "service",
      },
      timestamp,
    );
  }
  return ids;
}

/** The highest number in use under a prefix, or retired under it. */
function highest(
  state: State,
  key: string,
  pattern: RegExp,
  ids: string[],
): number {
  let max = state.highWater?.[key] ?? 0;
  for (const id of ids) {
    const m = pattern.exec(id);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return max;
}

/** The next identifier in a plan line: `P4-N009` after `P4-N008`. An
 * identifier is never reused, a removed node's included (invariant 1). */
export function nextNodeId(state: State, line: string): string {
  const n = highest(
    state,
    line,
    new RegExp(`^${line}-N(\\d+)$`),
    state.nodes.map((x) => x.id),
  );
  return `${line}-N${String(n + 1).padStart(3, "0")}`;
}

export function nextTaskId(state: State): string {
  const n = highest(
    state,
    "T",
    /^T(\d+)$/,
    state.tasks.map((x) => x.id),
  );
  return `T${String(n + 1).padStart(3, "0")}`;
}

export function nextDecisionId(state: State): string {
  const n = highest(
    state,
    "D",
    /^D(\d+)$/,
    state.decisions.map((x) => x.id),
  );
  return `D${String(n + 1).padStart(3, "0")}`;
}

/** The next improvement entry identifier, `IE-1` upward (P5-N111,
 * criterion 1): never padded, as the plan's own example writes it. */
export function nextImprovementId(state: State): string {
  const n = highest(
    state,
    "IE",
    /^IE-(\d+)$/,
    (state.improvements ?? []).map((x) => x.id),
  );
  return `IE-${n + 1}`;
}

/** Records removed identifiers' numbers, so none is minted again. */
function retire(state: State, ids: string[]): void {
  for (const id of ids) {
    const m =
      /^(P\d+)-N(\d+)$/.exec(id) ??
      /^(T)(\d+)$/.exec(id) ??
      /^(D)(\d+)$/.exec(id) ??
      // An improvement entry (P5-N101, child 6, criterion 7): closed
      // entries drop out of `state.improvements`, so their own
      // numbers need the same high-water guard a removed node's do.
      /^(IE)-(\d+)$/.exec(id);
    if (!m) continue;
    state.highWater ??= {};
    state.highWater[m[1]!] = Math.max(
      state.highWater[m[1]!] ?? 0,
      Number(m[2]),
    );
  }
}

/** The plan line of a node: `P4` of `P4-N006`. */
export function lineOf(id: string): string {
  return id.slice(0, id.indexOf("-"));
}

/** Adds the check node that carries a node's verification; the node
 * enters `verifying`. */
export function enterVerifying(state: State, node: Node): Node {
  node.stage = "verifying";
  node.done = null;
  const check: Node = {
    id: nextNodeId(state, lineOf(node.id)),
    kind: "check",
    title: `Verification of ${node.title}`,
    outcome: `${node.id} is verified against its outcome.`,
    stage: "specified",
    parent: node.id,
    repository: node.repository,
    after: [],
    hold: null,
    start: "auto",
    nextStep: "execute",
    docs: { ...node.docs },
    done: null,
    note: null,
  };
  state.nodes.push(check);
  return check;
}

/** Marks a node done with the date, its open check nodes with it, and
 * climbs: a broken-down parent whose work children are all done
 * enters verifying. Returns the nodes moved, in order. */
export function completeNode(
  state: State,
  node: Node,
  today: string,
): string[] {
  const moved: string[] = [];
  const byId = nodesById(state);
  const children = childrenOf(state);
  for (const c of openCheckNodes(node, children)) {
    c.stage = "done";
    c.done = today;
    c.hold = null;
    moved.push(`${c.id} done`);
  }
  node.stage = "done";
  node.done = today;
  moved.push(`${node.id} done ${today}`);
  moved.push(...applyDocsOnMerge(state, node.id));
  const parent = node.parent === null ? undefined : byId.get(node.parent);
  if (parent) moved.push(...climb(state, parent));
  return moved;
}

/**
 * The document paths the tasks of a node named for the time its pull
 * requests merge (P4-N031): every node, document and new path, in the
 * order the tasks were opened, a later entry replacing an earlier one.
 */
export function pendingDocs(
  state: State,
  nodeId: string,
): Array<{ node: string; kind: "plan" | "spec"; path: string }> {
  const byKey = new Map<
    string,
    { node: string; kind: "plan" | "spec"; path: string }
  >();
  for (const t of state.tasks) {
    if (t.node !== nodeId) continue;
    for (const entry of t.docsOnMerge ?? []) {
      for (const kind of ["plan", "spec"] as const) {
        const path = entry[kind];
        if (path !== undefined) {
          byKey.set(`${entry.node} ${kind}`, { node: entry.node, kind, path });
        }
      }
    }
  }
  return [...byKey.values()];
}

/** Sets the paths `pendingDocs` lists: called when the node is done,
 * which is when its pull requests have merged and the files are at
 * their new paths. A node removed since is passed by. */
export function applyDocsOnMerge(state: State, nodeId: string): string[] {
  const moved: string[] = [];
  for (const { node, kind, path } of pendingDocs(state, nodeId)) {
    const target = state.nodes.find((n) => n.id === node);
    if (!target || target.docs[kind] === path) continue;
    target.docs[kind] = path;
    moved.push(`${node} ${kind} ${path}`);
  }
  return moved;
}

/** True when `node` is a check node whose parent has at least one
 * work child: a higher review (P6-N009, child A2), derived here and
 * at the fire (`src/fire/decide.ts`) alike, carrying no field of its
 * own. A check node of a leaf node's `execute` close has no work
 * sibling and so is never one. */
export function isHigherReview(node: Node, state: State): boolean {
  if (node.kind !== "check" || node.parent === null) return false;
  return state.nodes.some(
    (c) => c.parent === node.parent && c.kind !== "check",
  );
}

/** A broken-down node whose work children are all done or parked, and
 * which has at least one, enters verifying with a check node. */
export function climb(state: State, parent: Node): string[] {
  if (parent.stage !== "broken-down") return [];
  const work = state.nodes.filter(
    (c) => c.parent === parent.id && c.kind !== "check",
  );
  if (work.length === 0) return [];
  if (!work.every((c) => c.stage === "done" || c.stage === "parked")) return [];
  const check = enterVerifying(state, parent);
  return [`${parent.id} verifying, check node ${check.id}`];
}

export interface RemoveInput {
  nodeId: string;
  /** Why the node is obsolete; goes in the commit and the journal. */
  reason: string;
  session?: string;
  /** Identifiers of done descendants the caller has seen and still
   * wants removed (P2-N091, criterion 1/2). Without naming every done
   * descendant here, the removal is refused and nothing commits. */
  confirmDone?: string[];
}

export interface RemoveResult {
  /** The node and its descendants, removed. */
  nodes: string[];
  tasks: string[];
  decisions: string[];
  /** Dependencies on a removed node, dropped from the nodes that had
   * them. */
  unlinked: string[];
  moved: string[];
  event: WriteEvent;
}

/**
 * Removes an obsolete node with its subtree, their tasks and their
 * decisions (decision 12: the plan shows only its latest version; git
 * keeps the history). A node that waited for a removed one no longer
 * does. Refused while a task is open in the subtree, and refused
 * while a descendant is done unless the caller names it in
 * `confirmDone` (P2-N091): a done node contributed an outcome, so it
 * is never removed unseen.
 */
export function removeNode(state: State, input: RemoveInput): RemoveResult {
  const node = state.nodes.find((n) => n.id === input.nodeId);
  if (!node) throw new NotFoundError(`no node ${input.nodeId}`);
  const children = childrenOf(state);
  const gone = new Set<string>();
  const collect = (n: Node): void => {
    gone.add(n.id);
    for (const c of children.get(n.id) ?? []) collect(c);
  };
  collect(node);
  const removedNodes = state.nodes.filter((n) => gone.has(n.id));
  const open = state.tasks.filter(
    (t) => gone.has(t.node) && t.status === "open",
  );
  if (open.length > 0) {
    throw new NotFoundError(
      `task ${open.map((t) => t.id).join(", ")} is open under ${node.id}; close it first`,
    );
  }
  const doneDescendants = removedNodes.filter(
    (n) => n.id !== node.id && n.stage === "done",
  );
  const confirmed = new Set(input.confirmDone ?? []);
  const unconfirmed = doneDescendants.filter((n) => !confirmed.has(n.id));
  if (unconfirmed.length > 0) {
    throw new NotFoundError(
      `${node.id} has done node(s) beneath it: ` +
        unconfirmed.map((n) => `${n.id} "${n.title}"`).join(", ") +
        ". Nothing was committed. To remove it anyway, list their identifiers in confirmDone.",
    );
  }
  const removedTasks = state.tasks.filter((t) => gone.has(t.node));
  const tasks = removedTasks.map((t) => t.id);
  // A removed task leaves the state file with its cost. The journal
  // keeps the sum on this line, so the record of what the removed
  // work cost does not depend on finding each task's own line.
  const cost = { in: 0, out: 0, cacheRead: 0, cacheWrite: 0 };
  for (const t of removedTasks) {
    cost.in += t.tokens.in ?? 0;
    cost.out += t.tokens.out ?? 0;
    cost.cacheRead += t.tokens.cacheRead ?? 0;
    cost.cacheWrite += t.tokens.cacheWrite ?? 0;
  }
  const costNote =
    cost.in + cost.out + cost.cacheRead + cost.cacheWrite > 0
      ? `, which cost ${cost.in} in, ${cost.out} out, ${cost.cacheRead} cache read, ${cost.cacheWrite} cache write`
      : "";
  const decisions = state.decisions
    .filter((d) => d.node !== null && gone.has(d.node))
    .map((d) => d.id);
  retire(state, [...gone, ...tasks, ...decisions]);
  state.nodes = state.nodes.filter((n) => !gone.has(n.id));
  state.tasks = state.tasks.filter((t) => !gone.has(t.node));
  state.decisions = state.decisions.filter(
    (d) => d.node === null || !gone.has(d.node),
  );
  const unlinked: string[] = [];
  for (const n of state.nodes) {
    const dropped = n.after.filter((d) => gone.has(d));
    if (dropped.length > 0) {
      n.after = n.after.filter((d) => !gone.has(d));
      unlinked.push(`${n.id} no longer waits for ${dropped.join(", ")}`);
    }
  }
  const parent =
    node.parent === null
      ? undefined
      : state.nodes.find((n) => n.id === node.parent);
  const moved = parent ? climb(state, parent) : [];
  const nodes = [...gone];
  const detail = [
    doneDescendants.length > 0
      ? `removed ${removedNodes.map((n) => `${n.id} "${n.title}"`).join(", ")}`
      : nodes.length > 1
        ? `with ${nodes.length - 1} node(s) below it`
        : "",
    tasks.length > 0 ? `tasks ${tasks.join(", ")}${costNote}` : "",
    decisions.length > 0 ? `decisions ${decisions.join(", ")}` : "",
    ...unlinked,
    ...moved,
  ].filter((s) => s !== "");
  return {
    nodes,
    tasks,
    decisions,
    unlinked,
    moved,
    event: {
      task: null,
      node: parent?.id ?? null,
      session: input.session ?? null,
      note: `node_remove ${node.id} "${node.title}"${detail.length > 0 ? ` (${detail.join("; ")})` : ""}: ${input.reason}`,
    },
  };
}

/** The fields of a node a task's scope is: a change to any of them
 * during the task is a stop condition. */
/** `text` cut to at most `max` words, the cut marked. */
export function fitWords(text: string, max: number): string {
  const words = text.trim().split(/\s+/);
  return words.length <= max
    ? text
    : `${words.slice(0, max - 1).join(" ")} [cut]`;
}

export function scopeOf(node: Node): string {
  return JSON.stringify({
    title: node.title,
    outcome: node.outcome,
    parent: node.parent,
    repository: node.repository,
    fence: node.fence ?? null,
    acceptanceCheck: node.acceptanceCheck ?? null,
    tools: node.tools ?? null,
    after: node.after,
    docs: node.docs,
    criteria: node.criteria ?? null,
    questions: node.questions ?? null,
  });
}

/** What a node's `value` reads as (P5-N121, criteria 2, 7): its own,
 * when it has one; otherwise the nearest ancestor's, marked
 * `inherited` and naming that ancestor; `null` when neither the node
 * nor any ancestor carries one — unrated. Computed here, at read
 * time, and stored nowhere; child 2 (lead time by level) reads it
 * the same way. */
export interface ValueReading {
  level: number;
  basis: LevelBasis;
  source: "own" | "inherited";
  /** The ancestor the value came from; present only when inherited. */
  ancestor?: string;
}

export function valueOf(
  node: Node,
  byId: Map<string, Node>,
): ValueReading | null {
  if (node.value) {
    return { level: node.value.level, basis: node.value.basis, source: "own" };
  }
  let current = node.parent === null ? undefined : byId.get(node.parent);
  while (current) {
    if (current.value) {
      return {
        level: current.value.level,
        basis: current.value.basis,
        source: "inherited",
        ancestor: current.id,
      };
    }
    current = current.parent === null ? undefined : byId.get(current.parent);
  }
  return null;
}

export interface OpenInput {
  nodeId: string;
  step: Step;
  role?: string;
  model?: string;
  summary?: string;
  session?: string;
  /** The repository the claim is for: refused when the node resolves
   * to another (design 3, S4). */
  repository?: string;
  /** Which of the three ways took the task; left to be read from a
   * preceding fire when omitted (P5-N010, criterion 2). */
  taken?: Taken;
}

export interface OpenResult {
  task: Task;
  event: WriteEvent;
  moved: string[];
  /** Present only for a `verify` claim: what the refusal of a second
   * verify by one session (P6-N009, child A2) read on this check
   * node, and the case it found — named whether or not it refused,
   * so a claim that goes on to open the task still says what the
   * check saw. */
  verifyRefusalCheck?: {
    read: string | null;
    case:
      | "first round"
      | "previous verify closed stale"
      | "previous verify's session is null"
      | "previous verify closed by another session"
      | "previous verify closed by this same session";
  };
}

/** The closed, non-stale `verify` task on `checkNodeId`, latest by
 * closing time (P6-N009, child A2): the "previous verify" rule 3
 * refuses a second one of to the same session. A task closed `stale`
 * is never it — the service closed it, no session did — so this
 * reads straight past one to whatever closed, non-stale round stands
 * before it. */
export function previousVerifyTask(
  state: State,
  checkNodeId: string,
): Task | undefined {
  const closed = state.tasks.filter(
    (t) =>
      t.node === checkNodeId &&
      t.step === "verify" &&
      t.status !== "open" &&
      t.status !== "stale" &&
      t.closed !== null,
  );
  return closed.reduce<Task | undefined>((latest, t) => {
    if (latest === undefined) return t;
    return t.closed! > latest.closed! ? t : latest;
  }, undefined);
}

/** Rule 3 (the plan, "The refusal of a second verify by one session"):
 * a mend is read by another reviewer. Refuses nothing itself — the
 * caller (`openTask`) throws on the one case this answers
 * `"previous verify closed by this same session"`; every other case
 * is informational, named in the claim's answer either way. No
 * setting turns this off and no project is exempt (criterion 3). */
export function checkVerifyRefusal(
  state: State,
  checkNodeId: string,
  session: string | undefined,
): NonNullable<OpenResult["verifyRefusalCheck"]> {
  const previous = previousVerifyTask(state, checkNodeId);
  if (previous === undefined) {
    // A stale close never counts as "the previous verify" (above), but
    // one having happened at all is still worth naming over a true
    // first round, where no verify task on this check node ever closed.
    const anyStale = state.tasks.some(
      (t) =>
        t.node === checkNodeId && t.step === "verify" && t.status === "stale",
    );
    return anyStale
      ? { read: null, case: "previous verify closed stale" }
      : { read: null, case: "first round" };
  }
  if (previous.session === null) {
    return { read: previous.id, case: "previous verify's session is null" };
  }
  if (session !== undefined && previous.session === session) {
    return {
      read: previous.id,
      case: "previous verify closed by this same session",
    };
  }
  return {
    read: previous.id,
    case: "previous verify closed by another session",
  };
}

/** True when a `fired` or `fired-session` event for `nodeId` and
 * `step` precedes a claim on it, since the node's last close — the
 * same window fire/decide.ts counts bare attempts from. The claim
 * this fire led to is not a bare attempt but the fire's own intended
 * effect, so it counts here exactly as a bare attempt does there
 * (P5-N010, criterion 2). */
export function firedPrecedesClaim(
  state: State,
  nodeId: string,
  step: Step,
  fired: readonly FiredLine[],
  firedSession: readonly FiredSessionLine[],
): boolean {
  const since = lastCloseTimestamp(state, nodeId);
  const matches = (node: string, s: string, ts: string) =>
    node === nodeId && s === step && (since === null || ts > since);
  return (
    fired.some((f) => matches(f.node, f.step, f.ts)) ||
    firedSession.some((f) => matches(f.node, f.step, f.ts))
  );
}

/** The claim: refuses a node that does not offer the step, opens the
 * task with the base commit, and moves an executed node to
 * `executing`. `fired` and `firedSession` are the journal's own
 * ledger lines, read before this write began: used only to default
 * `taken` to `"service"` when the call gives none (criterion 2). */
export function openTask(
  state: State,
  input: OpenInput,
  nextTaskId: string,
  timestamp: string,
  baseSha: string,
  fired: readonly FiredLine[] = [],
  firedSession: readonly FiredSessionLine[] = [],
): OpenResult {
  const node = state.nodes.find((n) => n.id === input.nodeId);
  if (!node) throw new NotFoundError(`no node ${input.nodeId}`);
  if (input.repository !== undefined) {
    const resolved = repositoryForStep(node, input.step, state);
    if (resolved !== input.repository) {
      throw new NotFoundError(
        `${node.id} belongs to ${resolved}, not ${input.repository}`,
      );
    }
  }
  const offer = offerOn(node, state);
  if (!offer.offered) {
    throw new NotFoundError(
      `${node.id} offers no step: ${describeUnavailable(offer.why)}`,
    );
  }
  if (!offer.steps.includes(input.step)) {
    throw new NotFoundError(
      `${node.id} is ${node.stage} and offers ${offer.steps.join(" or ")}, not ${input.step}`,
    );
  }
  // Rule 3, unconditional for every project (P6-N009, child A2,
  // criteria 1 to 3): a mend is read by another reviewer.
  let verifyRefusalCheck: OpenResult["verifyRefusalCheck"];
  if (input.step === "verify") {
    verifyRefusalCheck = checkVerifyRefusal(state, node.id, input.session);
    if (
      verifyRefusalCheck.case === "previous verify closed by this same session"
    ) {
      const previous = previousVerifyTask(state, node.id)!;
      throw new NotFoundError(
        `${node.id} offers no verify to session ${previous.session}: it closed ${previous.id}, this check node's previous verify, at ${previous.closed}. A mend is read by another reviewer.`,
      );
    }
  }
  let taken: Taken;
  if (input.taken !== undefined) {
    taken = input.taken;
  } else if (
    firedPrecedesClaim(state, node.id, input.step, fired, firedSession)
  ) {
    taken = "service";
  } else {
    throw new NotFoundError(
      `${node.id} ${input.step}: no fired event precedes this claim; pass taken ("assistant" or "delegated")`,
    );
  }
  const task: Task = {
    id: nextTaskId,
    node: node.id,
    step: input.step,
    status: "open",
    role: input.role ?? STEP_ROLES[input.step],
    model: input.model ?? null,
    session: input.session ?? null,
    tokens: { in: null, out: null },
    opened: timestamp,
    closed: null,
    base: baseSha,
    ref: null,
    pr: null,
    summary: input.summary ?? null,
    notes: null,
    taken,
  };
  state.tasks.push(task);
  const moved: string[] = [];
  if (input.step === "execute" && node.stage === "specified") {
    node.stage = "executing";
    moved.push(`${node.id} executing`);
  }
  return {
    task,
    moved,
    ...(verifyRefusalCheck !== undefined ? { verifyRefusalCheck } : {}),
    event: {
      task: task.id,
      node: node.id,
      session: input.session ?? null,
      note: `task_open ${task.id} on ${node.id}, ${input.step}${moved.length > 0 ? ` (${moved.join("; ")})` : ""}${input.summary ? `: ${input.summary}` : ""}`,
    },
  };
}

export function describeUnavailable(why: Unavailable): string {
  switch (why.reason) {
    case "done":
    case "parked":
      return `it is ${why.reason}`;
    case "in-progress":
      return "its children, or its check node, carry the work";
    case "hold":
      return `it is held ${why.hold.kind}: ${why.hold.reason}`;
    case "approval":
      return "its start waits for the owner's approval";
    case "open-task":
      return `task ${why.task} is open on it`;
    case "open-decision":
      return `decision ${why.decisions.join(", ")} is open on it; the owner answers it in the view`;
    case "paused":
      return `${why.by} above it is ${why.how}`;
    case "dependency":
      return `it waits for ${why.pending.join(", ")}`;
  }
}

export interface Ask {
  question: string;
  options?: string[];
  default: string;
  /** Parks the decision this ask opens (docs/process/runs.md): kept
   * in the plan, stopping no step. Refused on anything but a `closed`
   * close, naming the status (P6-N010, criterion 2). */
  parked?: boolean;
}

export interface CloseInput {
  taskId: string;
  status: Exclude<TaskStatus, "open">;
  summary: string;
  pr?: string;
  ref?: string;
  tokensIn?: number;
  tokensOut?: number;
  asks?: Ask[];
  /** What a planning step delivers, applied at close: a plan step
   * sets the outcome and the plan document, a specify step the
   * specification; applied with status `closed` only. */
  title?: string;
  outcome?: string;
  docs?: { plan?: string | null; spec?: string | null };
  /** What a `plan` or `specify` step closing `closed` says the node
   * offers next: `execute` or `break down`. A `specify` step closing
   * `closed` must give it (design 1). */
  next?: Node["nextStep"];
  /** The node's fence, delivered at a `specify` step's close with
   * status `closed`, as `docs` and `next` are (P6-N005, child A2).
   * Refused when the name is not in the registry, or its resolved
   * `roles` omit `implementer`. */
  fence?: string | null;
  /** The node's acceptance check, delivered at a `specify` step's
   * close with status `closed`, as `fence`, `docs` and `next` are
   * (P6-N006, child A1): null, or paths plus a command. Refused with
   * nothing committed unless every path is provably disjoint from the
   * node's fence. */
  acceptanceCheck?: AcceptanceCheck | null;
  /** What a `plan` or `specify` step closing `closed` delivers as the
   * node's criteria (docs/specs/p5-n092-criterion-status.md, The
   * field), as it delivers `docs`, `fence` and `next`. */
  criteria?: Node["criteria"];
  /** The `execute` step's own estimate, in whole minutes, delivered at
   * a `plan` or `specify` step's close with status `closed`, as
   * `title`, `outcome` and `docs` are (P2-N271, specification §3).
   * Neither writer is refused for a node that has one already; the
   * later value stands. */
  estimateMinutes?: Node["estimateMinutes"];
  /** The node's complexity, delivered at a `plan` or `specify` step's
   * close, as `criteria` is (P5-N121, criterion 4): `at` and `by`
   * (this task) are the close's own. Applied only at a `closed`
   * close. */
  complexity?: LevelInput;
  /** The node's questions, delivered at a `specify` step's close with
   * status `closed`, as `criteria` is (P6-N009, child A2): absent, or
   * 1 to 10 strings. A `closed` close with `next: "break down"` is
   * refused unless the node carries questions once this close's own
   * fields are applied: an interior node's check node has criteria to
   * read nowhere else. */
  questions?: Node["questions"];
  /** The node's custom tools, delivered at a `specify` step's close
   * with status `closed`, as `fence`, `docs` and `next` are (P6-N007,
   * child A1): null, or an object of the three tool points. */
  tools?: Tools | null;
  session?: string;
  /** The files or the report this task showcases (P5-N056): titles
   * and paths only, checked against the pull request's tree by the
   * caller before this runs — this records whatever it is given. */
  showcase?: Task["showcase"];
  /** What a verify close found (P6-N011, criterion 7): checked
   * against the project's finding-kind set by the caller before this
   * runs, since that set is a settings read this pure function
   * cannot do — this records whatever it is given and refuses only
   * the step. */
  findings?: Task["findings"];
  /** Friction the closing session saw, at most `FAULT_MAX_ENTRIES`
   * entries shaped as `findings` is (P5-N111, criterion 4): never
   * stored on the task — each becomes one improvement entry on the
   * task's node, `source: "session"`, in this same commit. On every
   * step and every status; absent or empty is accepted and counted as
   * none. */
  faults?: FindingEntry[];
  /** What a verify close's command ran (P6-N006, child A2): refused,
   * on a `closed` close of a node with an `acceptanceCheck`, when
   * absent or when `command` is not character-identical to it; its
   * `output` is bounded at `ACCEPTANCE_OUTPUT_BOUND_CHARS` and refused
   * outright over `ACCEPTANCE_OUTPUT_MAX_CHARS`. Refused on any step
   * but `verify`. Needs no I/O, so this runs the whole check itself. */
  acceptance?: AcceptanceRecord;
  /** A verify close's per-criterion verdicts (docs/specs/
   * p5-n092-criterion-status.md, The verdict): checked against the
   * verified node's `criteria` here — an unknown or repeated id is
   * refused, naming the id and the node, needing no I/O. On a node
   * with criteria, `closed` needs met for every one and refuses
   * otherwise, naming the criteria; `blocked` needs at least one
   * not-met when this is given, and absent at either sets
   * `verdictsAbsent` instead of refusing. Refused on any step but
   * `verify`, as `findings` and `acceptance` are. */
  verdicts?: VerdictEntry[];
  /** Each effective `atVerify` tool's result (P6-N007, child A3,
   * criteria 4, 5 and 9): read by the caller through A2's own module
   * before this runs (this needs no I/O), and recorded on the task
   * whichever way a verdict falls (D610) — never refused, and never
   * checked against the step here beyond where it is applied below.
   * Refused on any step but `verify`, as `findings` and `acceptance`
   * are. */
  toolRuns?: ToolRunResult[];
  /** A verify close's per-criterion test results (docs/specs/
   * p5-n128-test-result-on-a-criterion.md, What the close records):
   * read by the caller through the report-reading module before this
   * runs (this needs no I/O), and recorded on the task whichever way
   * a result falls (RU-019, D610) — never refused for it. Refused on
   * any step but `verify`, as `toolRuns` is. */
  testResults?: TestResultEntry[];
  /** The review round's full text (P6-N052): required at a verify
   * close's `closed`, `blocked` and `needs-judgment`, refused over
   * `REPORT_MAX_CHARS`. Refused on any step but `verify`. Written, in
   * this same commit, to the state repository rather than kept on the
   * task (./reviewFile.ts). */
  report?: string;
  /** The task, on the same node and in the same repository, whose
   * pull request this close's own `pr` replaces (P2-N255): the
   * caller has already read it through the App, found it not yet
   * merged, and already posted the comment and closed it on GitHub
   * (or recorded why that call was refused). Applied in this close's
   * own commit, so the state file is right even if GitHub cannot be
   * reached again. `taskToSupersede` finds the candidate; this only
   * records the decision, and never overwrites an existing
   * `supersededBy`. */
  supersedes?: string;
}

export interface CloseResult {
  task: Task;
  node: Node;
  event: WriteEvent;
  /** What moved, in order. */
  moved: string[];
  /** The decisions opened from the asks. */
  decisions: string[];
  /** Set when the close returns the session to the owner, and why. */
  stop: string | null;
}

/**
 * Records a task's result and runs the close-out. `scopeAtBase` is
 * the node's scope at the task's base commit, when the caller could
 * read it; a scope that changed since closes the task as
 * `needs-judgment` whatever status was given. `alreadyMerged`, read
 * by the caller before this runs, is `closeOut`'s own (P6-N008,
 * criterion 8).
 */
export function closeTask(
  state: State,
  input: CloseInput,
  scopeAtBase: string | null,
  today: string,
  timestamp: string,
  nextDecisionId: (state: State) => string,
  setting?: MergeRule,
  alreadyMerged?: boolean,
): CloseResult {
  const task = state.tasks.find((t) => t.id === input.taskId);
  if (!task) throw new NotFoundError(`no task ${input.taskId}`);
  if (task.status !== "open") throw new NotFoundError(notOpenTaskMessage(task));
  const node = state.nodes.find((n) => n.id === task.node);
  if (!node)
    throw new NotFoundError(`no node ${task.node} for task ${task.id}`);
  if (
    input.status === "closed" &&
    task.step === "specify" &&
    input.next === undefined
  ) {
    throw new NotFoundError(
      "a specify step closing closed must give `next`, `execute` or `break down`: what the node offers once specified",
    );
  }
  if (
    input.status === "closed" &&
    task.step === "specify" &&
    input.next === "break down"
  ) {
    const questionsAfter =
      input.questions !== undefined ? input.questions : node.questions;
    if (questionsAfter === undefined || questionsAfter.length === 0) {
      throw new NotFoundError(
        `refused: a specify step closing closed with next "break down" must leave ${node.id} carrying questions: an interior node's check node has criteria to read nowhere else. Nothing was committed.`,
      );
    }
  }
  if (input.findings !== undefined && task.step !== "verify") {
    throw new NotFoundError(
      `refused: findings are only for a verify close, not ${task.step}. Nothing was committed.`,
    );
  }
  if (input.acceptance !== undefined && task.step !== "verify") {
    throw new NotFoundError(
      `refused: acceptance is only for a verify close, not ${task.step}. Nothing was committed.`,
    );
  }
  if (input.verdicts !== undefined && task.step !== "verify") {
    throw new NotFoundError(
      `refused: verdicts is only for a verify close, not ${task.step}. Nothing was committed.`,
    );
  }
  if (input.toolRuns !== undefined && task.step !== "verify") {
    throw new NotFoundError(
      `refused: toolRuns is only for a verify close, not ${task.step}. Nothing was committed.`,
    );
  }
  if (input.testResults !== undefined && task.step !== "verify") {
    throw new NotFoundError(
      `refused: testResults is only for a verify close, not ${task.step}. Nothing was committed.`,
    );
  }
  if (input.report !== undefined && task.step !== "verify") {
    throw new NotFoundError(
      `refused: report is only for a verify close, not ${task.step}. Nothing was committed.`,
    );
  }
  if (input.report !== undefined && input.report.length > REPORT_MAX_CHARS) {
    throw new NotFoundError(
      `refused: report is ${input.report.length} characters, over the ${REPORT_MAX_CHARS} cap. Nothing was committed.`,
    );
  }

  let status = input.status;
  let summary = input.summary;
  let stop: string | null = null;
  const moved: string[] = [];
  let reportFile: { path: string; content: string } | undefined;
  const scopeChanged = scopeAtBase !== null && scopeAtBase !== scopeOf(node);
  if (scopeChanged) {
    status = "needs-judgment";
    // The prefix must not push a summary that fitted past the limit,
    // or the write itself is refused (invariant on a task's summary).
    summary = fitWords(
      `Scope changed during ${task.id}: the node's title, outcome, parent, repository, fence, dependencies or documents differ from its base commit. Given status ${input.status}: ${input.summary}`,
      SUMMARY_MAX_WORDS,
    );
    stop = `scope changed during ${task.id}; the owner confirms the result and lifts the hold`;
  }

  if (status !== "closed" && (input.asks ?? []).some((a) => a.parked)) {
    throw new NotFoundError(
      `refused: a parked ask needs a closed close, not ${status}. Nothing was committed.`,
    );
  }

  task.status = status;
  task.closed = timestamp;
  task.summary = summary;
  if (input.pr !== undefined) task.pr = input.pr;
  if (input.ref !== undefined) task.ref = input.ref;
  if (input.supersedes !== undefined && task.pr !== null) {
    const earlier = state.tasks.find((t) => t.id === input.supersedes);
    if (earlier && earlier.supersededBy === undefined) {
      earlier.supersededBy = task.pr;
    }
  }
  if (input.showcase !== undefined) task.showcase = input.showcase;
  if (input.findings !== undefined) task.findings = input.findings;
  if (input.toolRuns !== undefined) task.toolRuns = input.toolRuns;
  if (input.testResults !== undefined) task.testResults = input.testResults;
  // Criterion 4 (P5-N111): on every step and every status, before the
  // ask-driven hold below, so a fault is recorded even when the close
  // itself cannot finish the node.
  for (const fault of input.faults ?? []) {
    addImprovementEntry(
      state,
      {
        place: { node: node.id },
        text: fault.text,
        source: "session",
        session: input.session ?? task.session ?? "unknown",
      },
      timestamp,
    );
  }
  if (input.tokensIn !== undefined) task.tokens.in = input.tokensIn;
  if (input.tokensOut !== undefined) task.tokens.out = input.tokensOut;
  if (
    (input.tokensIn !== undefined || input.tokensOut !== undefined) &&
    task.costSource === undefined
  ) {
    task.costSource = "reported";
  }

  // Every ask becomes an open decision, whatever the status (owner,
  // 2026-11-16): a question is how a task that cannot finish hands
  // over, so it must not be lost when the task does not close
  // `closed`.
  const decisions: string[] = [];
  const openAsks = (on: Node): void => {
    for (const ask of input.asks ?? []) {
      if (ask.parked && on.stage === "done") {
        throw new NotFoundError(
          `refused: ${on.id} is done; a parked decision is never opened on a done node. Nothing was committed.`,
        );
      }
      const id = nextDecisionId(state);
      const decision: Decision = {
        id,
        node: on.id,
        question: ask.question,
        options: ask.options ?? [],
        default: ask.default,
        chosen: null,
        decided: null,
        rationale: `Asked by ${task.id} at close.`,
        standing: false,
        source: null,
        ...(ask.parked ? { parked: true } : {}),
      };
      state.decisions.push(decision);
      decisions.push(id);
    }
  };
  const verifies =
    task.step === "verify" && node.kind === "check" && node.parent !== null
      ? state.nodes.find((n) => n.id === node.parent)
      : undefined;
  // The acceptance record (P6-N006, child A2): on a node with an
  // acceptance check, a closed close needs one, character-identical
  // to the node's command, naming both when it refuses. Not refused
  // at blocked or needs-judgment for want of it (criterion 11), and
  // unaffected on a node with no acceptance check (criterion 13). The
  // output bound and its own cap apply whenever one is given.
  if (verifies !== undefined) {
    const acceptanceCheck = verifies.acceptanceCheck ?? null;
    if (status === "closed" && acceptanceCheck !== null) {
      if (input.acceptance === undefined) {
        throw new NotFoundError(
          `refused: a closed verify close on ${verifies.id} needs an acceptance record, naming its command ${JSON.stringify(acceptanceCheck.command)}. Nothing was committed.`,
        );
      }
      if (input.acceptance.command !== acceptanceCheck.command) {
        throw new NotFoundError(
          `refused: acceptance.command ${JSON.stringify(input.acceptance.command)} is not character-identical to ${verifies.id}'s acceptanceCheck.command ${JSON.stringify(acceptanceCheck.command)}. Nothing was committed.`,
        );
      }
    }
    if (input.acceptance !== undefined) {
      if (input.acceptance.output.length > ACCEPTANCE_OUTPUT_MAX_CHARS) {
        throw new NotFoundError(
          `refused: the acceptance record's output is ${input.acceptance.output.length} characters, over the ${ACCEPTANCE_OUTPUT_MAX_CHARS} cap. Nothing was committed.`,
        );
      }
      task.acceptance = {
        command: input.acceptance.command,
        exitCode: input.acceptance.exitCode,
        output: boundAcceptanceOutput(input.acceptance.output),
      };
    } else if (
      (status === "blocked" || status === "needs-judgment") &&
      acceptanceCheck !== null
    ) {
      // Criterion 11: never refused for want of it, but noted rather
      // than silently missing, so a later task and the reviewer see
      // the command was not run this round.
      task.acceptanceAbsent = true;
    }
  }
  // The per-criterion verdict (docs/specs/p5-n092-criterion-status.md,
  // The verdict): an id that is not one of the verified node's
  // criteria, or a repeated id, is refused naming the id and the
  // node, whether or not the node carries criteria at all — the
  // check a node with none fails for want of any id to match. On a
  // node whose criteria is present and non-empty, a closed close
  // needs met for every one and a blocked close at least one
  // not-met; a node whose criteria is absent or empty takes every
  // verify close exactly as today.
  if (verifies !== undefined) {
    const criteria = verifies.criteria ?? [];
    if (input.verdicts !== undefined) {
      const seen = new Set<string>();
      for (const v of input.verdicts) {
        if (seen.has(v.id)) {
          throw new NotFoundError(
            `refused: verdicts repeats id ${JSON.stringify(v.id)} on ${verifies.id}. Nothing was committed.`,
          );
        }
        seen.add(v.id);
        if (!criteria.some((c) => c.id === v.id)) {
          throw new NotFoundError(
            `refused: verdicts names id ${JSON.stringify(v.id)}, not a criterion of ${verifies.id}. Nothing was committed.`,
          );
        }
      }
    }
    if (criteria.length > 0) {
      if (status === "closed") {
        const given = new Map((input.verdicts ?? []).map((v) => [v.id, v]));
        const missing = criteria
          .filter((c) => !given.has(c.id))
          .map((c) => c.id);
        if (missing.length > 0) {
          throw new NotFoundError(
            `refused: a closed verify close on ${verifies.id} needs a verdict for every criterion; missing ${missing.join(", ")}. Nothing was committed.`,
          );
        }
        const notMet = criteria
          .filter((c) => given.get(c.id)!.verdict !== "met")
          .map((c) => c.id);
        if (notMet.length > 0) {
          throw new NotFoundError(
            `refused: a closed verify close on ${verifies.id} needs met on every criterion; ${notMet.join(", ")} carries another verdict. Nothing was committed.`,
          );
        }
      }
      if (
        status === "blocked" &&
        input.verdicts !== undefined &&
        !input.verdicts.some((v) => v.verdict === "not-met")
      ) {
        throw new NotFoundError(
          `refused: a blocked verify close on ${verifies.id} needs at least one not-met verdict. Nothing was committed.`,
        );
      }
    }
    if (input.verdicts !== undefined) {
      task.verdicts = input.verdicts;
    } else if (
      (status === "blocked" || status === "needs-judgment") &&
      criteria.length > 0
    ) {
      // As acceptanceAbsent is: never refused for want of it, but
      // noted rather than silently missing.
      task.verdictsAbsent = true;
    }
  }
  // The review round as a file (P6-N052): required at closed, blocked
  // and needs-judgment, never at a stale close, which no session
  // makes (criterion 2). Written, in this same commit, to the state
  // repository rather than kept on the task (./reviewFile.ts).
  if (verifies !== undefined) {
    if (
      (status === "closed" ||
        status === "blocked" ||
        status === "needs-judgment") &&
      input.report === undefined
    ) {
      throw new NotFoundError(
        `refused: a ${status} verify close on ${verifies.id} needs report, the round's full text. Nothing was committed.`,
      );
    }
    if (input.report !== undefined) {
      const rounds = reviewRoundsOf(state, verifies, childrenOf(state));
      const mine = rounds.find((r) => r.task.id === task.id);
      const round = mine ? mine.round : rounds.length + 1;
      reportFile = {
        path: reviewFilePath(verifies.id, round, task.id),
        content: renderReviewFile({
          verifiedNodeId: verifies.id,
          checkNodeId: node.id,
          taskId: task.id,
          status,
          session: task.session,
          model: task.model,
          date: today,
          pullRequests: pullRequestsOf(state, verifies.id),
          report: input.report,
        }),
      };
    }
  }
  if (status === "closed") {
    if (input.title !== undefined) node.title = input.title;
    if (input.outcome !== undefined) node.outcome = input.outcome;
    if (input.docs?.plan !== undefined) node.docs.plan = input.docs.plan;
    if (input.docs?.spec !== undefined) node.docs.spec = input.docs.spec;
    if (
      (task.step === "plan" || task.step === "specify") &&
      input.next !== undefined
    ) {
      node.nextStep = input.next;
    }
    if (task.step === "specify" && input.fence !== undefined) {
      assertFenceAssignable(state, input.fence);
      node.fence = input.fence;
    }
    if (task.step === "specify" && input.acceptanceCheck !== undefined) {
      node.acceptanceCheck = input.acceptanceCheck;
    }
    if (
      task.step === "specify" &&
      (input.fence !== undefined || input.acceptanceCheck !== undefined)
    ) {
      assertAcceptanceCheckDisjoint(state, node);
    }
    if (
      (task.step === "plan" || task.step === "specify") &&
      input.criteria !== undefined
    ) {
      node.criteria = input.criteria;
    }
    if (
      (task.step === "plan" || task.step === "specify") &&
      input.estimateMinutes !== undefined
    ) {
      node.estimateMinutes = input.estimateMinutes;
    }
    if (
      (task.step === "plan" || task.step === "specify") &&
      input.complexity !== undefined
    ) {
      node.complexity = {
        level: input.complexity.level,
        basis: input.complexity.basis,
        at: timestamp,
        by: task.id,
      };
    }
    if (task.step === "specify" && input.questions !== undefined) {
      node.questions = input.questions;
    }
    if (task.step === "specify" && input.tools !== undefined) {
      node.tools = input.tools;
    }
    // A verification's questions go on the node it verified: its own
    // check node is done now, and hidden. Opened before `closeOut`, so
    // a parked ask here is on the state a parked-decision check in
    // `closeOut` itself reads (P6-N010, criterion 3).
    const on = verifies ?? node;
    openAsks(on);
    const closed = closeOut(state, node, task, today, setting, alreadyMerged);
    moved.push(...closed.moved);
    if (decisions.length > 0) {
      stop = `${decisions.join(", ")} opened on ${on.id}; the owner answers in the view${on.stage === "done" ? "" : " before the next step"}`;
    } else if (closed.stop) {
      stop = closed.stop;
    }
  } else if (verifies !== undefined && status === "blocked") {
    // A failed verification. The hold on the check node is what hands
    // the node back: it offers `execute` again, for the rework, and
    // the rework's close gives the check node a new round. Nothing
    // here waits on the owner.
    node.hold = { kind: "blocked", reason: `${task.id}: ${summary}` };
    moved.push(
      `${node.id} failed`,
      `${verifies.id} offers execute again, for the rework`,
    );
    openAsks(node);
    if (decisions.length > 0) {
      stop = `${decisions.join(", ")} opened on ${node.id}; the owner answers in the view before the next verification`;
    }
  } else if (scopeChanged) {
    node.hold = { kind: "gated", reason: `${task.id}: ${summary}` };
    moved.push(`${node.id} held gated`);
    openAsks(node);
  } else if ((input.asks ?? []).length > 0) {
    // The questions are the hand-over: they gate the node until the
    // owner answers, and then it offers its step again. No hold, so
    // answering is the only thing the owner does.
    openAsks(node);
    moved.push(`${node.id} waits for ${decisions.join(", ")}`);
    stop = `${decisions.join(", ")} opened on ${node.id}; the owner answers in the view, and the node offers its step again once they are answered`;
  } else if (status === "blocked") {
    node.hold = { kind: "blocked", reason: `${task.id}: ${summary}` };
    moved.push(`${node.id} held blocked`);
    stop = `${node.id} is blocked; the owner lifts the hold in the view`;
  } else if (status === "needs-judgment") {
    node.hold = { kind: "gated", reason: `${task.id}: ${summary}` };
    moved.push(`${node.id} held gated`);
    stop = `${node.id} needs the owner's judgment; the owner lifts the hold in the view`;
  }

  return {
    task,
    node,
    moved,
    decisions,
    stop,
    event: {
      task: task.id,
      node: node.id,
      session: input.session ?? null,
      note: `task_close ${task.id} ${status}${moved.length > 0 ? ` (${moved.join("; ")})` : ""}: ${summary}`,
      ...(reportFile ? { reportFile } : {}),
    },
  };
}

/** The move a closed step makes (the table in the plan), and, when it
 * defers a verify close rather than finishing the node, the `stop`
 * that hands the session back to the owner (P6-N008, criterion 5: a
 * deferred verify close answered none). `alreadyMerged`, read by the
 * caller before this runs, is true only when every one of the
 * verified node's pull requests is already merged on GitHub and no
 * parked decision defers it: the merge rule's deferral is then moot,
 * and the done move runs in this commit instead of holding gated
 * (P6-N008, criterion 8). A parked decision alone still defers it, so
 * the caller never sets this true while one is open. */
function closeOut(
  state: State,
  node: Node,
  task: Task,
  today: string,
  setting?: MergeRule,
  alreadyMerged?: boolean,
): { moved: string[]; stop?: string } {
  const children = childrenOf(state);
  switch (task.step) {
    case "plan":
      if (node.stage === "identified") {
        node.stage = "planned";
        return { moved: [`${node.id} planned`] };
      }
      return { moved: [] };
    case "specify":
      if (node.stage === "planned") {
        node.stage = "specified";
        return { moved: [`${node.id} specified`] };
      }
      return { moved: [] };
    case "break down":
      if (node.stage === "specified" || node.stage === "executing") {
        node.stage = "broken-down";
        return { moved: [`${node.id} broken-down`] };
      }
      return { moved: [] };
    case "execute": {
      if (node.stage === "verifying") {
        // The rework: the failed check node gets a new round.
        const out: string[] = [];
        for (const c of openCheckNodes(node, children)) {
          c.hold = null;
          c.stage = "specified";
          out.push(`${c.id} specified again`);
        }
        return { moved: out };
      }
      if (node.stage === "specified" || node.stage === "executing") {
        const check = enterVerifying(state, node);
        return { moved: [`${node.id} verifying, check node ${check.id}`] };
      }
      return { moved: [] };
    }
    case "verify": {
      if (node.kind !== "check") return { moved: [] };
      const byId = nodesById(state);
      const parent = node.parent === null ? undefined : byId.get(node.parent);
      if (!parent) return { moved: [] };
      // A parked decision or an owner-approves merge rule on the
      // verified node defers the done move and the merge together
      // (P6-N008, criterion 5; P6-N010, F2, criterion 3): the check
      // node is held `gated`, naming each cause, and the parent stays
      // `verifying` until none remains (criterion 4).
      const causes = deferredCauses(state, parent, setting);
      if (causes.length > 0 && !alreadyMerged) {
        const reason = deferredReason(causes);
        node.hold = { kind: "gated", reason };
        const stop =
          effectiveMergeRule(parent, setting) === "owner-approves"
            ? `${parent.id} is verified and waits for your accept (merge rule owner-approves)`
            : `${parent.id} is verified and waits for the owner: ${reason}`;
        return { moved: [`${node.id} held gated, ${reason}`], stop };
      }
      return { moved: completeNode(state, parent, today) };
    }
  }
}

export interface AddInput {
  parentId: string | null;
  /** The plan line of a root node, `P5`; a child takes its parent's. */
  line?: string;
  title: string;
  outcome: string | null;
  /** The repository the node's work is claimed from, `owner/name`, or
   * null for the project's coordinating repository. When absent, a
   * child takes its parent's repository, as a root takes the
   * project's (P2-N086). */
  repository?: string | null;
  after?: string[];
  docs?: { plan: string | null; spec: string | null };
  stage?: "identified" | "planned" | "specified";
  start?: Node["start"];
  note?: string;
  /** The fence this node's work is checked against, by name, or null
   * (the default): a `break down` step may enter a child `specified`
   * with its fence already set (P6-N005, child A2). Refused when the
   * name is not in the registry, or its resolved `roles` omit
   * `implementer`. */
  fence?: string | null;
  /** The node's acceptance check, by paths and a command, or null (the
   * default): a `break down` step may enter a child with one already
   * set (P6-N006, child A1). Refused with nothing committed unless
   * every path is provably disjoint from `fence`. */
  acceptanceCheck?: AcceptanceCheck | null;
  /** The node's criteria, by id and text, or absent (the default): a
   * `break down` step may enter a child with its criteria already
   * set, as it may `fence` and `acceptanceCheck` (docs/specs/
   * p5-n092-criterion-status.md, The field). */
  criteria?: Node["criteria"];
  /** The node's questions, by string, or absent (the default): a
   * `break down` step may enter a child with its questions already
   * set, as it may `criteria` (P6-N009, child A2). */
  questions?: Node["questions"];
  /** The node's custom tools, by the three points, or null (the
   * default): a `break down` step may enter a child with its tools
   * already set (P6-N007, child A1). */
  tools?: Tools | null;
  /** The run's stop condition (docs/process/runs.md): refused with a
   * budgeted ancestor, naming it (P6-N010, criterion 6) — a brand new
   * node has no descendants yet to carry one of its own. */
  budget?: Node["budget"];
  /** The node's own merge rule, past the project's setting (D433): a
   * fresh node carries no `mergeRule` unless this names one, and
   * `owner-approves` is the only value a task alone may give it. */
  mergeRule?: Node["mergeRule"];
  /** The open task this add is part of, when there is one: like
   * `node_update`, only `owner-approves` may be set under a task
   * alone (D433). */
  task?: string;
  ownerInstruction?: string;
  session?: string;
}

/** Adds a node with the next identifier in its line. `addedAt` is the
 * commit's own timestamp, written onto the node's `added` field (the
 * shape `opened` gives a decision at `decision_open`, P5-N101, child
 * 4, "Lead time"): never passed through `AddInput`, so nothing but
 * this call can set it. */
export function addNode(
  state: State,
  input: AddInput,
  addedAt: string,
): { node: Node; event: WriteEvent } {
  assertFenceAssignable(state, input.fence);
  let line: string;
  let parentMoved = "";
  let parentRepository: string | null = null;
  if (input.parentId !== null) {
    const parent = state.nodes.find((n) => n.id === input.parentId);
    if (!parent) throw new NotFoundError(`no node ${input.parentId}`);
    line = lineOf(parent.id);
    parentRepository = parent.repository;
    // A node with children is broken down (invariant 3).
    if (
      parent.stage === "identified" ||
      parent.stage === "planned" ||
      parent.stage === "specified" ||
      parent.stage === "executing"
    ) {
      parent.stage = "broken-down";
      parentMoved = `; ${parent.id} broken-down`;
    }
  } else {
    if (!input.line || !/^P\d+$/.test(input.line))
      throw new NotFoundError("a root node needs its plan line, such as P5");
    line = input.line;
  }
  const node: Node = {
    id: nextNodeId(state, line),
    kind: "work",
    title: input.title,
    // A child's work is claimed from its parent's repository by
    // default (as a check node's is, enterVerifying), and a root
    // starts in the project's coordinating repository, unless this
    // write names one of its own (P2-N086): a child whose work is in
    // another repository than its parent's.
    repository:
      input.repository !== undefined ? input.repository : parentRepository,
    outcome: input.outcome,
    stage: input.stage ?? "identified",
    parent: input.parentId,
    after: input.after ?? [],
    hold: null,
    start: input.start ?? "auto",
    nextStep: "execute",
    docs: input.docs ?? { plan: null, spec: null },
    added: addedAt,
    done: null,
    note: input.note ?? null,
    ...(input.fence !== undefined ? { fence: input.fence } : {}),
    ...(input.acceptanceCheck !== undefined
      ? { acceptanceCheck: input.acceptanceCheck }
      : {}),
    ...(input.criteria !== undefined ? { criteria: input.criteria } : {}),
    ...(input.questions !== undefined ? { questions: input.questions } : {}),
    ...(input.tools !== undefined ? { tools: input.tools } : {}),
    ...(input.budget !== undefined ? { budget: input.budget } : {}),
    ...(input.mergeRule !== undefined ? { mergeRule: input.mergeRule } : {}),
  };
  if (
    node.mergeRule !== undefined &&
    node.mergeRule !== "owner-approves" &&
    input.task !== undefined
  ) {
    // A session under a task may only raise the bar (D433): node_add
    // may set owner-approves under a task alone; on-green needs the
    // owner's instruction or the view.
    throw new NotFoundError(
      "refused: a new node's merge rule may only be raised under a task; on-green needs the owner's instruction or the view. Nothing was committed.",
    );
  }
  if (node.budget !== undefined) {
    // A fresh node has no descendants of its own yet; only its
    // ancestors can already carry a budget (P6-N010, criterion 6).
    for (const a of ancestorsOf(node, nodesById(state))) {
      if (a.budget !== undefined) {
        throw new NotFoundError(
          `refused: ${a.id} already carries a budget; no node nests under another's run. Nothing was committed.`,
        );
      }
    }
  }
  assertAcceptanceCheckDisjoint(state, node);
  state.nodes.push(node);
  return {
    node,
    event: {
      task: null,
      node: node.id,
      session: input.session ?? null,
      note: `node_add ${node.id} under ${input.parentId ?? "no parent"}: ${node.title}${parentMoved}`,
    },
  };
}

/** The pull requests of a node's closed tasks: what must be merged
 * for the node to be done (owner, 2026-11-11). */
export function pullRequestsOf(state: State, nodeId: string): string[] {
  const out: string[] = [];
  for (const t of state.tasks) {
    if (t.node === nodeId && t.status === "closed" && t.pr !== null) {
      if (!out.includes(t.pr)) out.push(t.pr);
    }
  }
  return out;
}

/**
 * A node's superseded pull requests (P2-N255): for each closed execute
 * task of the node that carries `supersededBy`, its `pr` mapped to
 * that value. Recorded on the task at the moment of supersession
 * (`taskToSupersede`, applied by `closeTask` below), not derived from
 * close order — the derivation this replaces (P2-N146) could not tell
 * a replaced pull request from a second one a node legitimately
 * carries in the same repository. Signature and callers unchanged.
 */
export function supersededPullRequestsOf(
  state: State,
  nodeId: string,
): Map<string, string> {
  const out = new Map<string, string>();
  for (const t of state.tasks) {
    if (
      t.node === nodeId &&
      t.status === "closed" &&
      t.step === "execute" &&
      t.pr !== null &&
      t.supersededBy !== undefined
    ) {
      out.set(t.pr, t.supersededBy);
    }
  }
  return out;
}

/**
 * A node's merge set (P2-N255, the specification, "The merge set"):
 * its pull requests, less every superseded one — what must merge for
 * it to be done. Every place that merges, or waits for a merge, reads
 * this instead of `pullRequestsOf` alone, so a superseded pull
 * request is left out whether it is open or closed.
 */
export function mergeSetOf(state: State, nodeId: string): string[] {
  const superseded = supersededPullRequestsOf(state, nodeId);
  return pullRequestsOf(state, nodeId).filter((ref) => !superseded.has(ref));
}

/**
 * The task on `nodeId` whose pull request a new execute close's own
 * pull request `pr` replaces (P2-N255): the most recently closed
 * execute task of the node, in the same repository as `pr`, whose own
 * pull request differs from it and carries no `supersededBy` yet.
 * `undefined` when there is none — the node's first execute close, or
 * one in a different repository. Pure: the caller still reads the
 * candidate's own pull request through the App to tell whether it is
 * already merged, which this never guesses.
 */
export function taskToSupersede(
  state: State,
  nodeId: string,
  excludeTaskId: string,
  pr: string,
): Task | undefined {
  const repo = parsePullRequestRef(pr);
  if (!repo) return undefined;
  const sameRepo = (ref: string): boolean => {
    const parsed = parsePullRequestRef(ref);
    return (
      parsed !== null &&
      parsed.owner === repo.owner &&
      parsed.repo === repo.repo
    );
  };
  const candidates = state.tasks.filter(
    (t) =>
      t.node === nodeId &&
      t.id !== excludeTaskId &&
      t.status !== "open" &&
      t.step === "execute" &&
      t.pr !== null &&
      t.pr !== pr &&
      t.supersededBy === undefined &&
      sameRepo(t.pr),
  );
  if (candidates.length === 0) return undefined;
  return candidates.reduce((a, b) =>
    (a.closed ?? "") >= (b.closed ?? "") ? a : b,
  );
}

export const FULL_SHA = /^[0-9a-f]{40}$/;

/** A round that stopped for the owner, per repository (P2-N295): the
 * node's most recent `execute` task in that repository whose status
 * is `needs-judgment`, `blocked` or `stale` — the three a round that
 * did not close `closed` can carry — that recorded a pull request and
 * carries no `supersededBy` yet. An open task is excluded: its pull
 * request is still being worked. One entry per repository, ordered as
 * the repositories first appear in `state.tasks`. Reads the state
 * file only: the commit, where the task recorded none, is read
 * through the App by the caller, not here. */
export function roundsToContinue(
  state: State,
  nodeId: string,
): Array<{ task: string; pr: string; ref: string | null }> {
  const latestByRepo = new Map<string, Task>();
  const order: string[] = [];
  for (const t of state.tasks) {
    if (
      t.node !== nodeId ||
      t.step !== "execute" ||
      t.pr === null ||
      t.supersededBy !== undefined ||
      (t.status !== "needs-judgment" &&
        t.status !== "blocked" &&
        t.status !== "stale")
    ) {
      continue;
    }
    const repo = parsePullRequestRef(t.pr);
    if (!repo) continue;
    const key = `${repo.owner}/${repo.repo}`;
    const existing = latestByRepo.get(key);
    if (!existing) order.push(key);
    if (!existing || (t.closed ?? "") >= (existing.closed ?? "")) {
      latestByRepo.set(key, t);
    }
  }
  return order.map((key) => {
    const t = latestByRepo.get(key)!;
    return { task: t.id, pr: t.pr!, ref: t.ref };
  });
}

/**
 * For each pull request of a node, the head it had when the last
 * execute task on it closed, which the service recorded as that
 * task's `ref`. A pull request no execute task closed with a recorded
 * head, as every one from before 2026-11-17, has no entry.
 */
export function expectedHeads(
  state: State,
  nodeId: string,
): Map<string, { sha: string; task: string }> {
  const out = new Map<string, { sha: string; task: string }>();
  for (const t of state.tasks) {
    if (
      t.node === nodeId &&
      t.status === "closed" &&
      t.step === "execute" &&
      t.pr !== null &&
      t.ref !== null &&
      FULL_SHA.test(t.ref)
    ) {
      // Tasks are in the order they were opened: the last one wins.
      out.set(t.pr, { sha: t.ref, task: t.id });
    }
  }
  return out;
}

/**
 * The pull requests a task's close merges before it commits, when the
 * close is `closed`: a planning step (plan, specify, break down) has
 * no verification, so its own pull request merges at its close; an
 * execute step's merges at its verification; a verify step merges the
 * pull requests of the node it verifies.
 */
export function mergesAtClose(
  state: State,
  task: Task,
  pr: string | null,
  setting?: MergeRule,
): string[] {
  if (task.step === "execute") return [];
  if (task.step === "verify") {
    const check = state.nodes.find((n) => n.id === task.node);
    if (!check || check.kind !== "check" || check.parent === null) return [];
    const parent = state.nodes.find((n) => n.id === check.parent);
    // A parked decision or an owner-approves merge rule on the
    // verified node defers the merge along with the done move
    // (P6-N008, criterion 5; P6-N010, F2, criterion 3): both wait for
    // every deferring cause to clear.
    if (parent && deferredCauses(state, parent, setting).length > 0) {
      return [];
    }
    return mergeSetOf(state, check.parent);
  }
  return pr === null ? [] : [pr];
}

export interface CostInput {
  taskId: string;
  tokensIn: number;
  tokensOut: number;
  cacheRead?: number;
  cacheWrite?: number;
  /** The model that produced most of the output. */
  model?: string;
  source: CostSource;
  session?: string;
}

/**
 * Records a task's measured cost (owner, 2026-11-11): tokens by type
 * and the model, on an open or a closed task. A later record replaces
 * an earlier one, so a hook that fires again after a refused close
 * leaves the whole span's figure. Tokens, not money: sessions bill to
 * the subscription.
 *
 * `costSource` is set by plain assignment, as every field here is:
 * where a key lands in the object no longer decides where it lands in
 * the file, because `formatState` takes each object's field order from
 * its schema (P4-N057).
 */
export function recordCost(
  state: State,
  input: CostInput,
): { task: Task; event: WriteEvent } {
  const task = state.tasks.find((t) => t.id === input.taskId);
  if (!task) throw new NotFoundError(`no task ${input.taskId}`);
  task.tokens = {
    in: input.tokensIn,
    out: input.tokensOut,
    ...(input.cacheRead === undefined ? {} : { cacheRead: input.cacheRead }),
    ...(input.cacheWrite === undefined ? {} : { cacheWrite: input.cacheWrite }),
  };
  if (input.model !== undefined) task.model = input.model;
  task.costSource = input.source;
  return {
    task,
    event: {
      task: task.id,
      node: task.node,
      session: input.session ?? null,
      note: `task_cost ${task.id}: ${input.tokensIn} in, ${input.tokensOut} out${input.cacheRead === undefined ? "" : `, ${input.cacheRead} cache read`}${input.cacheWrite === undefined ? "" : `, ${input.cacheWrite} cache write`}${input.model ? `, ${input.model}` : ""} (${input.source})`,
    },
  };
}

export interface HighlightsInput {
  text: string;
  session: string;
}

/**
 * Replaces the project's highlights (P5-N052, criterion 1): the text,
 * who wrote it, when, and `baseSha` — the commit the plan's own
 * content stood at going into this write, which `highlights_set`
 * itself changes nothing of. Needs no open task and no
 * `ownerInstruction`: a session's own account of progress is never a
 * node's work.
 */
export function setHighlights(
  state: State,
  input: HighlightsInput,
  at: string,
  baseSha: string,
): { event: WriteEvent } {
  state.highlights = {
    text: input.text,
    at,
    session: input.session,
    sha: baseSha,
  };
  return {
    event: {
      task: null,
      node: null,
      session: input.session,
      note: `highlights_set: ${input.text.length} character(s)`,
    },
  };
}

export interface ImprovementInput {
  place: ImprovementPlace;
  text: string;
  source: ImprovementSource;
  session: string;
  /** What the entry concerns (P5-N101, child 10, criterion 16): absent
   * reads as this project's own product. */
  about?: ImprovementAbout;
  /** Present only on a copy routed in from another project's own list
   * (criterion 16): names that project and the entry it came from. */
  from?: ImprovementFrom;
  /** The flow this entry is a departure of (P5-N101, child 7,
   * criterion 14): a departure the service cannot see for itself,
   * recorded by hand and counted against that flow's adherence.
   * Refused, naming the id, when the state holds no such flow. */
  flow?: string;
}

/**
 * Appends one entry to the project's improvement list and commits
 * (P5-N111, criteria 1 and 2): declared as `setHighlights` is — needs
 * no open task and no `ownerInstruction`, and adds and changes no
 * node, task or decision. `session` fills the entry's `by` as well as
 * the event's own `session`: the writer's own identifier, whichever
 * of the three ways in wrote it.
 */
export function addImprovementEntry(
  state: State,
  input: ImprovementInput,
  at: string,
): { entry: ImprovementEntry; event: WriteEvent } {
  if (input.flow !== undefined) {
    requireFlowExists(state, input.flow);
  }
  const entry: ImprovementEntry = {
    id: nextImprovementId(state),
    at,
    source: input.source,
    by: input.session,
    place: input.place,
    text: input.text,
    ...(input.about !== undefined ? { about: input.about } : {}),
    ...(input.from !== undefined ? { from: input.from } : {}),
    ...(input.flow !== undefined ? { flow: input.flow } : {}),
  };
  state.improvements = [...(state.improvements ?? []), entry];
  return {
    entry,
    event: {
      task: null,
      node: input.place.node ?? null,
      session: input.session,
      note: `improvement_add ${entry.id}: ${entry.text}`,
    },
  };
}

export interface ImprovementCloseInput {
  entryId: string;
  /** Why it is closed now; goes in the commit and the journal, the
   * entry's own record standing there since this drops it from the
   * state file. */
  reason: string;
  session?: string;
}

/** Drops one open improvement entry from the state file (P5-N101,
 * child 6, criterion 7): closing is never editing an entry's own
 * fields, only removing it, its full record kept in the journal line
 * this commit writes rather than the state file from here on.
 * Refused, naming the entry, when it is not open. `retire` guards
 * its own identifier the same way a removed node's is guarded, so a
 * later `improvement_add` never mints it again. */
export function closeImprovementEntry(
  state: State,
  input: ImprovementCloseInput,
): { entry: ImprovementEntry; event: WriteEvent } {
  const open = state.improvements ?? [];
  const entry = open.find((e) => e.id === input.entryId);
  if (!entry) {
    throw new NotFoundError(`no open improvement entry ${input.entryId}`);
  }
  state.improvements = open.filter((e) => e.id !== input.entryId);
  retire(state, [entry.id]);
  return {
    entry,
    event: {
      task: null,
      node: entry.place.node ?? null,
      session: input.session ?? null,
      note:
        `improvement_close ${entry.id} (${entry.source}, ` +
        `${JSON.stringify(entry.place)}): ${entry.text} — closed: ${input.reason}`,
    },
  };
}
