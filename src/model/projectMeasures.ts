/**
 * The project's seven value measures (P5-N101, child 4; D605's
 * answer): each over a window, naming the value it returns, its unit,
 * its direction and its source, never resting on a text match of a
 * note (criterion 11). Pure, no I/O: `src/stateTools.ts`'s
 * `measures_read` reads the state and the journal and hands this
 * module what it needs, mirroring `src/model/runMeasures.ts`'s own
 * split for a run's own figures — these are the project's over time,
 * and where the two overlap this module cites `run_read`'s own
 * (criterion 11).
 */

import {
  LEVEL_MAX,
  LEVEL_MIN,
  type Decision,
  type Node,
  type State,
  type Task,
} from "./schema.js";
import type { FiredSessionLine, TaskOpenLine } from "../fire/ledger.js";
import { answeredFires } from "../fire/ledger.js";
import { nodesById } from "./check.js";
import { valueOf } from "./loop.js";
import {
  ownerActionsByKind,
  type KindTotal,
  type NullFigure,
} from "./runMeasures.js";
import type { CloseRefusedLine, StepOfferedLine } from "./measuresLedger.js";
import type { MergeRefusedLine } from "../planRegister/pullRequests.js";

/** A measure's own answer (criterion 10): the value, its unit, its
 * direction and its source, always; `reason`, in place of a number,
 * for a window with no line to read (RU-019); `detail` for whatever
 * breakdown the measure's own row in the plan also names. */
export interface MeasureFigure {
  readonly value: number | null;
  readonly unit: string;
  readonly direction: "lower is better" | "higher is better";
  readonly source: string;
  readonly reason?: string;
  readonly detail?: Record<string, unknown>;
}

export interface ProjectMeasures {
  readonly decisionWait: MeasureFigure;
  readonly offeredStepWait: MeasureFigure;
  readonly bareFires: MeasureFigure;
  readonly reworkAndRefusals: MeasureFigure;
  readonly costPerNodeDone: MeasureFigure;
  readonly handActions: MeasureFigure;
  readonly leadTime: MeasureFigure;
}

export interface MeasureWindow {
  readonly from: string;
  readonly until: string;
  readonly label: string;
}

const DAY_MS = 24 * 3600 * 1000;
const WEEK_MS = 7 * DAY_MS;

function isoNoMillis(d: Date): string {
  return d.toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** The project's fixed five windows (part 3 of the plan): the last 7
 * days, and each of the 4 weeks before that, nearest first. */
export function projectMeasureWindows(until: Date): MeasureWindow[] {
  const windows: MeasureWindow[] = [];
  for (let i = 0; i < 5; i += 1) {
    const windowUntil = new Date(until.getTime() - i * WEEK_MS);
    const windowFrom = new Date(windowUntil.getTime() - WEEK_MS);
    windows.push({
      from: isoNoMillis(windowFrom),
      until: isoNoMillis(windowUntil),
      label:
        i === 0
          ? "the last 7 days"
          : `${i * 7} to ${(i + 1) * 7} days before that`,
    });
  }
  return windows;
}

function inWindow(ts: string, from: string, until: string): boolean {
  return ts >= from && ts < until;
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1]! + sorted[mid]!) / 2
    : sorted[mid]!;
}

/** The 90th percentile of `values`, nearest-rank (criterion 10 asks
 * for "90th-percentile", not an interpolated one). */
function p90(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil(0.9 * sorted.length) - 1),
  );
  return sorted[idx]!;
}

function hoursBetween(startTs: string, endTs: string): number {
  return (Date.parse(endTs) - Date.parse(startTs)) / 3_600_000;
}

export function daysBetween(startTs: string, endTs: string): number {
  return (Date.parse(endTs) - Date.parse(startTs)) / DAY_MS;
}

/**
 * The owner's own time while the loop stands still (criterion 11,
 * refinement 2): `decided` is the only date decisions have carried
 * from the start, so a decision's wait is read against the start of
 * its `decided` day — a day-granular reading of an hours figure,
 * since nothing finer exists before this measure's own `opened`
 * field accumulates history of its own. Split by who closed it: the
 * owner, in the view, or a session under the D423 trial.
 */
export function decisionWait(
  decisions: readonly Decision[],
  from: string,
  until: string,
): MeasureFigure {
  const source =
    "the decision's `opened` field against `decided`, split by who closed it " +
    "(the specification's refinement 2)";
  const unit = "hours";
  const direction = "lower is better" as const;
  const candidates = decisions.filter(
    (d) =>
      d.decided !== null && inWindow(`${d.decided}T00:00:00Z`, from, until),
  );
  const withOpened = candidates.filter((d) => d.opened !== undefined);
  if (withOpened.length === 0) {
    return {
      value: null,
      unit,
      direction,
      source,
      reason:
        candidates.length === 0
          ? "no decision closed in this window"
          : `${candidates.length} decision(s) closed in this window, none carrying an opened field`,
    };
  }
  const waits = withOpened.map((d) =>
    Math.max(0, hoursBetween(d.opened!, `${d.decided}T00:00:00Z`)),
  );
  const byCloser: Record<string, number> = {};
  for (const d of withOpened) {
    const who = d.answeredBy === "view" ? "view" : "session";
    byCloser[who] = (byCloser[who] ?? 0) + 1;
  }
  return {
    value: median(waits),
    unit,
    direction,
    source,
    detail: {
      p90: p90(waits),
      count: withOpened.length,
      byCloser,
      excludedForNoOpenedField: candidates.length - withOpened.length,
    },
  };
}

/**
 * Ready work not being worked (criterion 11, refinements 1 and 2):
 * the wait from a `step-offered` line to the task that claimed it —
 * the first task opened on the same node and step at or after the
 * offer. An offer with no claim yet is excluded, not counted as an
 * indefinite wait.
 */
export function offeredStepWait(
  stepOffered: readonly StepOfferedLine[],
  taskOpens: readonly TaskOpenLine[],
  tasks: readonly Task[],
  from: string,
  until: string,
): MeasureFigure {
  const source = "`step-offered` against the task that claimed it";
  const unit = "hours";
  const direction = "lower is better" as const;
  const inWindowOffers = stepOffered.filter((l) => inWindow(l.ts, from, until));
  if (inWindowOffers.length === 0) {
    return {
      value: null,
      unit,
      direction,
      source,
      reason: "no step was newly offered in this window",
    };
  }
  const opensByNode = new Map<string, string[]>();
  for (const t of tasks) {
    if (t.opened === null) continue;
    const list = opensByNode.get(t.node);
    if (list) list.push(t.opened);
    else opensByNode.set(t.node, [t.opened]);
  }
  for (const list of opensByNode.values()) list.sort();
  const waits: number[] = [];
  let unclaimed = 0;
  for (const offer of inWindowOffers) {
    const opens = opensByNode.get(offer.node) ?? [];
    const claim = opens.find((ts) => ts >= offer.ts);
    if (claim === undefined) {
      unclaimed += 1;
      continue;
    }
    waits.push(Math.max(0, hoursBetween(offer.ts, claim)));
  }
  if (waits.length === 0) {
    return {
      value: null,
      unit,
      direction,
      source,
      reason: `${inWindowOffers.length} step(s) offered in this window, none claimed yet`,
    };
  }
  return {
    value: median(waits),
    unit,
    direction,
    source,
    detail: { count: waits.length, unclaimed },
  };
}

/**
 * Fires that bought nothing (criterion 11, refinement 3): no new
 * source, no new event, no hand match — `answeredFires` is P6-N011's
 * own, run here over a window instead of a run.
 */
export function bareFires(
  firedSession: readonly FiredSessionLine[],
  taskOpens: readonly TaskOpenLine[],
  from: string,
  until: string,
): MeasureFigure {
  const source =
    "`fired-session` against the tasks' sessions, as `run_read` defines " +
    "(`answeredFires`), run over a window instead of a run";
  const unit = "count (and share)";
  const direction = "lower is better" as const;
  const inWindowFires = firedSession.filter((l) => inWindow(l.ts, from, until));
  if (inWindowFires.length === 0) {
    return {
      value: null,
      unit,
      direction,
      source,
      reason: "no fire started a session in this window",
    };
  }
  const answered = answeredFires(inWindowFires, taskOpens);
  const bare = inWindowFires.filter(
    (f) => !answered.has(`${f.ts}|${f.node}|${f.step}|${f.task}`),
  );
  return {
    value: bare.length,
    unit,
    direction,
    source,
    detail: {
      total: inWindowFires.length,
      share: bare.length / inWindowFires.length,
    },
  };
}

/**
 * Work done twice (criterion 11): execute tasks opened after a
 * blocked verify on the same node, project-wide; `close-refused` and
 * `merge-refused` beside it, mutually exclusive outcomes of the same
 * `task_close` call (`src/stateTools.ts`). The value is the three
 * counted together — the detail breaks them apart, and rework also
 * per node.
 */
export function reworkAndRefusals(
  state: State,
  closeRefused: readonly CloseRefusedLine[],
  mergeRefused: readonly MergeRefusedLine[],
  from: string,
  until: string,
): MeasureFigure {
  const source =
    "execute tasks after a blocked verify (`run_read`'s " +
    "`reviewRoundsAndRework`, run over a window instead of a run); " +
    "`close-refused`; `merge-refused`";
  const unit = "count";
  const direction = "lower is better" as const;
  const checkParent = new Map<string, string>();
  for (const n of state.nodes) {
    if (n.kind === "check" && n.parent !== null)
      checkParent.set(n.id, n.parent);
  }
  const blockedClosedAt: { node: string; ts: string }[] = [];
  for (const t of state.tasks) {
    if (t.step !== "verify" || t.status !== "blocked" || t.closed === null) {
      continue;
    }
    const parent = checkParent.get(t.node) ?? t.node;
    blockedClosedAt.push({ node: parent, ts: t.closed });
  }
  const reworkPerNode: Record<string, number> = {};
  let reworkTotal = 0;
  for (const t of state.tasks) {
    if (t.step !== "execute" || t.opened === null) continue;
    if (!inWindow(t.opened, from, until)) continue;
    const isRework = blockedClosedAt.some(
      (b) => b.node === t.node && t.opened! > b.ts,
    );
    if (isRework) {
      reworkPerNode[t.node] = (reworkPerNode[t.node] ?? 0) + 1;
      reworkTotal += 1;
    }
  }
  const refusedCloses = closeRefused.filter((l) => inWindow(l.ts, from, until));
  const refusedMerges = mergeRefused.filter((l) => inWindow(l.ts, from, until));
  const total = reworkTotal + refusedCloses.length + refusedMerges.length;
  if (total === 0) {
    return {
      value: 0,
      unit,
      direction,
      source,
      detail: {
        reworkInAll: 0,
        reworkPerNode: {},
        refusedCloses: 0,
        refusedMerges: 0,
      },
    };
  }
  return {
    value: total,
    unit,
    direction,
    source,
    detail: {
      reworkInAll: reworkTotal,
      reworkPerNode,
      refusedCloses: refusedCloses.length,
      refusedMerges: refusedMerges.length,
    },
  };
}

/**
 * What a finished node costs (criterion 11): the tasks of every node
 * that reached `done` in the window, by token type, per node and per
 * role; a task with no measured cost is named rather than silently
 * read as zero.
 */
export function costPerNodeDone(
  state: State,
  from: string,
  until: string,
): MeasureFigure {
  const source =
    "the tasks' `tokens` and `costSource` (P6-N011), of nodes done in " +
    "the window, as `run_read` defines (`usageAndModels`), run over a " +
    "window instead of a run";
  const unit = "tokens (in + out)";
  const direction = "lower is better" as const;
  const doneNodes = state.nodes.filter(
    (n) => n.done !== null && inWindow(`${n.done}T00:00:00Z`, from, until),
  );
  if (doneNodes.length === 0) {
    return {
      value: null,
      unit,
      direction,
      source,
      reason: "no node reached done in this window",
    };
  }
  const doneIds = new Set(doneNodes.map((n) => n.id));
  const perNode: Record<
    string,
    { in: number; out: number; cacheRead: number; cacheWrite: number }
  > = {};
  const perRole: Record<
    string,
    { in: number; out: number; cacheRead: number; cacheWrite: number }
  > = {};
  const noCostTasks: string[] = [];
  let totalIn = 0;
  let totalOut = 0;
  for (const t of state.tasks) {
    if (!doneIds.has(t.node)) continue;
    const row = {
      in: t.tokens.in ?? 0,
      out: t.tokens.out ?? 0,
      cacheRead: t.tokens.cacheRead ?? 0,
      cacheWrite: t.tokens.cacheWrite ?? 0,
    };
    const node = (perNode[t.node] ??= {
      in: 0,
      out: 0,
      cacheRead: 0,
      cacheWrite: 0,
    });
    node.in += row.in;
    node.out += row.out;
    node.cacheRead += row.cacheRead;
    node.cacheWrite += row.cacheWrite;
    const role = t.role ?? "none";
    const roleRow = (perRole[role] ??= {
      in: 0,
      out: 0,
      cacheRead: 0,
      cacheWrite: 0,
    });
    roleRow.in += row.in;
    roleRow.out += row.out;
    roleRow.cacheRead += row.cacheRead;
    roleRow.cacheWrite += row.cacheWrite;
    totalIn += row.in;
    totalOut += row.out;
    if (t.costSource === undefined) noCostTasks.push(t.id);
  }
  return {
    value: totalIn + totalOut,
    unit,
    direction,
    source,
    detail: {
      nodesDone: doneNodes.length,
      totalIn,
      totalOut,
      perNode,
      perRole,
      noCostTasks,
      noCostTaskCount: noCostTasks.length,
    },
  };
}

/**
 * Work the orchestrator left to the owner (criterion 11, refinement
 * 4): `ownerActionsByKind` (`run_read`'s own) run over a window
 * instead of a run; a hand merge is named here as a gap, never
 * counted, since nothing sets a `kind` for one.
 */
export function handActions(
  journalText: string,
  viewSessionLabel: string,
  from: string,
  until: string,
): MeasureFigure {
  const source =
    "`state-written` lines whose session is the view's own, by `kind` " +
    "(`run_read`'s `ownerActionsByKind`); a hand merge sets no kind, and is " +
    "named here as a gap, never counted";
  const unit = "count";
  const direction = "lower is better" as const;
  const figure: KindTotal | NullFigure = ownerActionsByKind(
    journalText,
    viewSessionLabel,
    from,
    until,
  );
  if ("byKind" in figure) {
    return {
      value: figure.total,
      unit,
      direction,
      source,
      detail: { byKind: figure.byKind },
    };
  }
  return { value: null, unit, direction, source, reason: figure.reason };
}

/** One row of a lead-time-by-level table (P5-N121, child 2,
 * refinement 2): the median days and the count it was taken over, or
 * `median: null` with a reason when `count` is below
 * `improve.minimumPerCell` (RU-019). */
export interface LevelCell {
  readonly median: number | null;
  readonly count: number;
  readonly reason?: string;
}

/** A lead-time-by-level table's row keys: the five levels
 * `levelProblem` (schema.ts) fixes, as strings, plus `"unrated"` for
 * a node with neither its own level nor, for value, a rated
 * ancestor. */
export type LevelCellKey = "1" | "2" | "3" | "4" | "5" | "unrated";

export type LevelTable = Readonly<Record<LevelCellKey, LevelCell>>;

/** How thin a window's complexity and value ratings are (criterion
 * 11, RU-019): over the same work nodes done in the window as the two
 * tables, how many carry a complexity, by basis, and how many carry a
 * value of their own, an inherited one, or none. */
export interface LeadTimeCoverage {
  readonly complexity: {
    readonly estimate: number;
    readonly model: number;
    readonly none: number;
  };
  readonly value: {
    readonly own: number;
    readonly inherited: number;
    readonly none: number;
  };
}

/** `leadTime`'s own `detail` keys (criterion 9), named here so a
 * reader of `MeasureFigure.detail` — typed `Record<string, unknown>`
 * so the model needs no schema change (refinement 2) — can cast to
 * something narrower than `unknown`. */
export interface LeadTimeDetail {
  readonly count: number;
  readonly excludedForNoAddedField: number;
  readonly byComplexity: LevelTable;
  readonly byValue: LevelTable;
  readonly coverage: LeadTimeCoverage;
  readonly minimumPerCell: number;
  readonly excludedCheckNodes: number;
}

function levelCell(
  days: readonly number[],
  minimumPerCell: number,
  label: string,
): LevelCell {
  if (days.length < minimumPerCell) {
    return {
      median: null,
      count: days.length,
      reason:
        `${days.length} node(s) ${label}, fewer than improve.minimumPerCell ` +
        `(${minimumPerCell})`,
    };
  }
  return { median: median(days), count: days.length };
}

/** One lead-time-by-level table (criterion 9): `entries` pairs each
 * work node's lead time in days with its level, `null` when the node
 * carries none — counted in the `"unrated"` row instead. */
function levelTable(
  entries: ReadonlyArray<{ level: number | null; days: number }>,
  minimumPerCell: number,
): LevelTable {
  const byLevel = new Map<number, number[]>();
  const unrated: number[] = [];
  for (const entry of entries) {
    if (entry.level === null) {
      unrated.push(entry.days);
    } else {
      const list = byLevel.get(entry.level);
      if (list) list.push(entry.days);
      else byLevel.set(entry.level, [entry.days]);
    }
  }
  const table = {} as Record<LevelCellKey, LevelCell>;
  for (let level = LEVEL_MIN; level <= LEVEL_MAX; level += 1) {
    const days = byLevel.get(level) ?? [];
    table[String(level) as LevelCellKey] = levelCell(
      days,
      minimumPerCell,
      `at level ${level}`,
    );
  }
  table.unrated = levelCell(unrated, minimumPerCell, "unrated");
  return table;
}

function countComplexityBasis(
  nodes: readonly Node[],
): LeadTimeCoverage["complexity"] {
  let estimate = 0;
  let model = 0;
  let none = 0;
  for (const n of nodes) {
    if (!n.complexity) none += 1;
    else if (n.complexity.basis === "model") model += 1;
    else estimate += 1;
  }
  return { estimate, model, none };
}

function countValueBasis(
  nodes: readonly Node[],
  byId: Map<string, Node>,
): LeadTimeCoverage["value"] {
  let own = 0;
  let inherited = 0;
  let none = 0;
  for (const n of nodes) {
    const reading = valueOf(n, byId);
    if (!reading) none += 1;
    else if (reading.source === "own") own += 1;
    else inherited += 1;
  }
  return { own, inherited, none };
}

/**
 * How long a piece of work takes to land (criterion 11, D605): the
 * median days from a node's `added` field to it reaching `done`, for
 * nodes done in the window — the shape `opened` gives decision wait.
 * `detail` also answers lead time by complexity level and by value
 * level, over the window's work nodes only — a check node has no
 * plan or specify step and so carries no complexity (refinement 3) —
 * each cell with its count, the unrated in a cell of their own, and a
 * cell below `minimumPerCell` null with its reason (criterion 9); and
 * `excludedCheckNodes`, how many check nodes done in the window
 * carried an `added` field, counted in the headline value but not in
 * either table (D670's default: the headline stands as D605 defined
 * it).
 */
export function leadTime(
  state: State,
  from: string,
  until: string,
  minimumPerCell: number,
): MeasureFigure {
  const source = "the node's `added` field against `done`";
  const unit = "days";
  const direction = "lower is better" as const;
  const doneInWindow = state.nodes.filter(
    (n) => n.done !== null && inWindow(`${n.done}T00:00:00Z`, from, until),
  );
  const withAdded = doneInWindow.filter(
    (n): n is Node & { added: string } => n.added !== undefined,
  );
  if (withAdded.length === 0) {
    return {
      value: null,
      unit,
      direction,
      source,
      reason:
        doneInWindow.length === 0
          ? "no node reached done in this window"
          : `${doneInWindow.length} node(s) done in this window, none carrying an added field`,
    };
  }
  const withDays = withAdded.map((n) => ({
    node: n,
    days: Math.max(0, daysBetween(n.added, `${n.done}T00:00:00Z`)),
  }));
  const days = withDays.map((w) => w.days);
  const excludedCheckNodes = withDays.filter(
    (w) => w.node.kind === "check",
  ).length;
  const workWithDays = withDays.filter((w) => w.node.kind === "work");
  const byId = nodesById(state);
  const byComplexity = levelTable(
    workWithDays.map((w) => ({
      level: w.node.complexity ? w.node.complexity.level : null,
      days: w.days,
    })),
    minimumPerCell,
  );
  const byValue = levelTable(
    workWithDays.map((w) => {
      const reading = valueOf(w.node, byId);
      return { level: reading ? reading.level : null, days: w.days };
    }),
    minimumPerCell,
  );
  const workDoneInWindow = doneInWindow.filter((n) => n.kind === "work");
  const coverage: LeadTimeCoverage = {
    complexity: countComplexityBasis(workDoneInWindow),
    value: countValueBasis(workDoneInWindow, byId),
  };
  return {
    value: median(days),
    unit,
    direction,
    source,
    detail: {
      count: withAdded.length,
      excludedForNoAddedField: doneInWindow.length - withAdded.length,
      byComplexity,
      byValue,
      coverage,
      minimumPerCell,
      excludedCheckNodes,
    },
  };
}

/** One node's own lead time (P5-N121, criterion 13), the days
 * `leadTime` reads for a node already `done`; `null` while it is not
 * done, or carries no `added` to read from. */
export function nodeLeadTimeDays(node: Node): number | null {
  if (node.done === null || node.added === undefined) return null;
  return Math.max(0, daysBetween(node.added, `${node.done}T00:00:00Z`));
}

export interface BuildProjectMeasuresInput {
  readonly state: State;
  readonly journalText: string;
  readonly stepOffered: readonly StepOfferedLine[];
  readonly closeRefused: readonly CloseRefusedLine[];
  readonly mergeRefused: readonly MergeRefusedLine[];
  readonly firedSession: readonly FiredSessionLine[];
  readonly taskOpens: readonly TaskOpenLine[];
  readonly viewSessionLabel: string;
  /** `improve.minimumPerCell` (P5-N121, child 2, criterion 10),
   * parsed by the caller as `causeParent` is. */
  readonly minimumPerCell: number;
}

/** Every measure for one window (criterion 10). */
export function buildProjectMeasures(
  input: BuildProjectMeasuresInput,
  from: string,
  until: string,
): ProjectMeasures {
  return {
    decisionWait: decisionWait(input.state.decisions, from, until),
    offeredStepWait: offeredStepWait(
      input.stepOffered,
      input.taskOpens,
      input.state.tasks,
      from,
      until,
    ),
    bareFires: bareFires(input.firedSession, input.taskOpens, from, until),
    reworkAndRefusals: reworkAndRefusals(
      input.state,
      input.closeRefused,
      input.mergeRefused,
      from,
      until,
    ),
    costPerNodeDone: costPerNodeDone(input.state, from, until),
    handActions: handActions(
      input.journalText,
      input.viewSessionLabel,
      from,
      until,
    ),
    leadTime: leadTime(input.state, from, until, input.minimumPerCell),
  };
}

export interface ProjectMeasuresWindowResult extends MeasureWindow {
  readonly measures: ProjectMeasures;
}

/** Every measure over the project's fixed five windows (criterion 10). */
export function buildProjectMeasuresOverWindows(
  input: BuildProjectMeasuresInput,
  until: Date,
): ProjectMeasuresWindowResult[] {
  return projectMeasureWindows(until).map((w) => ({
    ...w,
    measures: buildProjectMeasures(input, w.from, w.until),
  }));
}
