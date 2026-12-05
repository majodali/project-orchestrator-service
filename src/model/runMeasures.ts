/**
 * What a run measures (P6-N011, child A): the four measures `run_read`
 * adds to a run's answer, each traced to its source — pure, no I/O.
 * The caller (`src/stateTools.ts`) reads the journal and the state and
 * hands this module what it needs, mirroring `src/model/run.ts`'s own
 * split from `src/fire/budgetRun.ts`.
 */

import type { Node, State, Task } from "./schema.js";
import { nodeAndDescendants } from "./run.js";
import type {
  ParsedRunJournal,
  RunAttentionLine,
  ViewFocusLine,
} from "./runLedger.js";
import type {
  FiredSessionLine,
  FiredLine,
  MergeWatchLine,
} from "../fire/ledger.js";
import { sessionBody } from "../fire/ledger.js";
import type { MeasureSettings } from "../measure/settings.js";

/** A figure with no line to read: null, never zero, with the reason
 * (RU-019, "a run with no such line answers null and a reason"). */
export interface NullFigure {
  readonly value: null;
  readonly reason: string;
}

export interface KindTotal {
  readonly label: "estimate";
  readonly byKind: Record<string, number>;
  readonly total: number;
}

export interface FocusFigure {
  readonly label: "estimate";
  readonly seconds: number;
  readonly posts: number;
  readonly capReached: boolean;
}

export interface PrFigure {
  readonly count: number;
  readonly source: string;
}

export interface RunMeasures {
  readonly ownerActions: KindTotal | NullFigure;
  readonly focus: FocusFigure | NullFigure;
  readonly attentionMinutes: number | null;
  readonly pullRequests: {
    readonly opened: PrFigure;
    readonly merged: PrFigure;
    readonly held: PrFigure;
    readonly reverted: PrFigure;
  };
  readonly reviewRounds: {
    readonly inAll: number;
    readonly perNode: Record<string, number>;
  };
  readonly rework: {
    readonly inAll: number;
    readonly perNode: Record<string, number>;
  };
  readonly findingsByKind: Record<string, number>;
  /** The finding kinds the `measure` section read, D452's set absent
   * one (P6-N011, criterion 11): named here so the answer says which
   * set `findingsByKind` was checked against. */
  readonly findingKinds: readonly string[];
  readonly usage: {
    readonly byPullRequest: Record<string, UsageRow>;
    readonly byRole: Record<string, UsageRow>;
    readonly noCostTasks: readonly string[];
    readonly noCostTaskCount: number;
    readonly totalOmitsNoCostTasks: true;
    readonly sessionsWithNoTask: number;
    readonly firesWithNoSession: number;
    readonly unparsableSessionBodies: number;
  };
  readonly modelsPerRole: Record<string, RoleModels>;
}

export interface UsageRow {
  readonly tokens: {
    readonly in: number;
    readonly out: number;
    readonly cacheRead: number;
    readonly cacheWrite: number;
  };
  readonly models: readonly string[];
  readonly noCostCount: number;
}

export interface RoleModels {
  readonly models: Record<string, number>;
  readonly noModelCount: number;
  readonly measuredCount: number;
  readonly unmeasuredCount: number;
}

function addTokens(
  into: { in: number; out: number; cacheRead: number; cacheWrite: number },
  t: Task,
): void {
  into.in += t.tokens.in ?? 0;
  into.out += t.tokens.out ?? 0;
  into.cacheRead += t.tokens.cacheRead ?? 0;
  into.cacheWrite += t.tokens.cacheWrite ?? 0;
}

/** The owner's actions, by kind, from the `state-written` lines whose
 * `session` is the view's own (P6-N011, spec criterion 2). */
export function ownerActionsByKind(
  journalText: string,
  viewSessionLabel: string,
  sinceTs: string,
  untilTs: string,
): KindTotal | NullFigure {
  const byKind: Record<string, number> = {};
  let total = 0;
  for (const rawLine of journalText.split("\n")) {
    const line = rawLine.trim();
    if (line === "") continue;
    let obj: unknown;
    try {
      obj = JSON.parse(line);
    } catch {
      continue;
    }
    if (typeof obj !== "object" || obj === null) continue;
    const rec = obj as Record<string, unknown>;
    if (
      rec.event !== "state-written" ||
      rec.session !== viewSessionLabel ||
      typeof rec.ts !== "string" ||
      rec.ts < sinceTs ||
      rec.ts > untilTs
    ) {
      continue;
    }
    const kind = typeof rec.kind === "string" ? rec.kind : "other";
    byKind[kind] = (byKind[kind] ?? 0) + 1;
    total += 1;
  }
  if (total === 0) {
    return { value: null, reason: "no owner action is recorded for this run" };
  }
  return { label: "estimate", byKind, total };
}

/** The time the view was in focus, summed from `view-focus` lines
 * inside the run's bounds (P6-N011, "The time the view was in
 * focus"): whether the daily cap was reached on any day the run
 * spans, read from the lines actually written — a day that reached
 * `perDayCap` accepted posts refused the rest, so the count itself
 * tells us. */
export function focusFigure(
  viewFocus: readonly ViewFocusLine[],
  project: string,
  sinceTs: string,
  untilTs: string,
  perDayCap: number,
): FocusFigure | NullFigure {
  const inBounds = viewFocus.filter(
    (l) => l.project === project && l.ts >= sinceTs && l.ts <= untilTs,
  );
  if (inBounds.length === 0) {
    return {
      value: null,
      reason: "no view-focus line is recorded for this run",
    };
  }
  const seconds = inBounds.reduce((sum, l) => sum + l.seconds, 0);
  const byDay = new Map<string, number>();
  for (const l of viewFocus) {
    if (l.project !== project) continue;
    const day = l.ts.slice(0, 10);
    byDay.set(day, (byDay.get(day) ?? 0) + 1);
  }
  const capReached = [...byDay.values()].some((count) => count >= perDayCap);
  return { label: "estimate", seconds, posts: inBounds.length, capReached };
}

/** The owner's own minutes for one run: the last `run-attention` line
 * for this node and number, null when none was entered. */
export function attentionMinutes(
  runAttention: readonly RunAttentionLine[],
  nodeId: string,
  number: number,
): number | null {
  const lines = runAttention
    .filter((l) => l.node === nodeId && l.number === number)
    .sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0));
  return lines.length > 0 ? lines[lines.length - 1]!.minutes : null;
}

/** The four pull-request figures (P6-N011, spec criterion 5): each
 * naming its source. */
export function pullRequestFigures(
  state: State,
  tasksUnder: readonly Task[],
  pullRequests: readonly string[],
  mergeWatchOpens: readonly MergeWatchLine[],
  prReverted: readonly { readonly pr: string }[],
  sinceTs: string,
  untilTs: string,
): RunMeasures["pullRequests"] {
  const mergedPrs = new Set(
    mergeWatchOpens
      .filter((m) => m.ts >= sinceTs && m.ts <= untilTs)
      .map((m) => m.pr),
  );
  const merged = pullRequests.filter((pr) => mergedPrs.has(pr));
  const revertedPrs = new Set(prReverted.map((l) => l.pr));
  const reverted = pullRequests.filter((pr) => revertedPrs.has(pr));
  const nodesByPr = new Map<string, string>();
  for (const t of tasksUnder) {
    if (t.pr !== null && !nodesByPr.has(t.pr)) nodesByPr.set(t.pr, t.node);
  }
  const held = pullRequests.filter((pr) => {
    const nodeId = nodesByPr.get(pr);
    if (nodeId === undefined) return false;
    const node = state.nodes.find((n) => n.id === nodeId);
    if (!node || node.stage === "done") return false;
    const hasHold = node.hold !== null;
    const hasOpenDecision = state.decisions.some(
      (d) => d.node === nodeId && d.chosen === null,
    );
    return hasHold || hasOpenDecision;
  });
  return {
    opened: { count: pullRequests.length, source: "the run's tasks" },
    merged: {
      count: merged.length,
      source: "the merge-watch lines; a merge made by hand writes none",
    },
    held: {
      count: held.length,
      source: "point-in-time, at the answer's commit",
    },
    reverted: {
      count: reverted.length,
      source: "the owner's mark",
    },
  };
}

/** Review rounds and rework (P6-N011, spec criterion 6): the verify
 * tasks of the check nodes under the run, and the execute tasks
 * opened on a node after a verify on it closed `blocked`. */
export function reviewRoundsAndRework(
  state: State,
  scope: ReadonlySet<string>,
  sinceTs: string,
): {
  reviewRounds: RunMeasures["reviewRounds"];
  rework: RunMeasures["rework"];
} {
  const checkNodeParent = new Map<string, string>();
  for (const n of state.nodes) {
    if (n.kind === "check" && n.parent !== null)
      checkNodeParent.set(n.id, n.parent);
  }
  const reviewPerNode: Record<string, number> = {};
  let reviewTotal = 0;
  const blockedClosedAt: { node: string; ts: string }[] = [];
  for (const t of state.tasks) {
    if (t.step !== "verify" || !scope.has(t.node)) continue;
    if (t.opened === null || t.opened < sinceTs) continue;
    const parent = checkNodeParent.get(t.node) ?? t.node;
    reviewPerNode[parent] = (reviewPerNode[parent] ?? 0) + 1;
    reviewTotal += 1;
    if (t.status === "blocked" && t.closed !== null) {
      blockedClosedAt.push({ node: parent, ts: t.closed });
    }
  }
  const reworkPerNode: Record<string, number> = {};
  let reworkTotal = 0;
  for (const t of state.tasks) {
    if (t.step !== "execute" || !scope.has(t.node)) continue;
    if (t.opened === null) continue;
    const isRework = blockedClosedAt.some(
      (b) => b.node === t.node && t.opened !== null && t.opened > b.ts,
    );
    if (isRework) {
      reworkPerNode[t.node] = (reworkPerNode[t.node] ?? 0) + 1;
      reworkTotal += 1;
    }
  }
  return {
    reviewRounds: { inAll: reviewTotal, perNode: reviewPerNode },
    rework: { inAll: reworkTotal, perNode: reworkPerNode },
  };
}

/** Findings by kind (P6-N011, spec criterion 7): summed across the
 * run's tasks. */
export function findingsByKind(
  tasksUnder: readonly Task[],
): Record<string, number> {
  const byKind: Record<string, number> = {};
  for (const t of tasksUnder) {
    for (const f of t.findings ?? []) {
      byKind[f.kind] = (byKind[f.kind] ?? 0) + 1;
    }
  }
  return byKind;
}

/** Usage by pull request and by role, and the model each role's tasks
 * ran on (P6-N011, spec criteria 8, 9). */
export function usageAndModels(
  tasksUnder: readonly Task[],
  firedSession: readonly FiredSessionLine[],
  fired: readonly FiredLine[],
  sinceTs: string,
  untilTs: string,
): { usage: RunMeasures["usage"]; modelsPerRole: Record<string, RoleModels> } {
  interface MutableRow {
    tokens: { in: number; out: number; cacheRead: number; cacheWrite: number };
    models: string[];
    noCostCount: number;
  }
  interface MutableRoleModels {
    models: Record<string, number>;
    noModelCount: number;
    measuredCount: number;
    unmeasuredCount: number;
  }
  const byPullRequest: Record<string, MutableRow> = {};
  const byRole: Record<string, MutableRow> = {};
  const noCostTasks: string[] = [];
  const modelsPerRole: Record<string, MutableRoleModels> = {};

  const ensureRow = (
    map: Record<string, MutableRow>,
    key: string,
  ): MutableRow => {
    if (!map[key]) {
      map[key] = {
        tokens: { in: 0, out: 0, cacheRead: 0, cacheWrite: 0 },
        models: [],
        noCostCount: 0,
      };
    }
    return map[key]!;
  };

  for (const t of tasksUnder) {
    if (t.pr !== null) {
      const row = ensureRow(byPullRequest, t.pr);
      addTokens(row.tokens, t);
      if (t.model !== null && !row.models.includes(t.model)) {
        row.models.push(t.model);
      }
      if (t.costSource === undefined) row.noCostCount += 1;
    }
    const role = t.role ?? "none";
    const roleRow = ensureRow(byRole, role);
    addTokens(roleRow.tokens, t);
    if (t.model !== null && !roleRow.models.includes(t.model)) {
      roleRow.models.push(t.model);
    }
    if (t.costSource === undefined) {
      roleRow.noCostCount += 1;
      noCostTasks.push(t.id);
    }

    if (!modelsPerRole[role]) {
      modelsPerRole[role] = {
        models: {},
        noModelCount: 0,
        measuredCount: 0,
        unmeasuredCount: 0,
      };
    }
    const rm = modelsPerRole[role]!;
    if (t.model === null) {
      rm.noModelCount += 1;
    } else {
      rm.models[t.model] = (rm.models[t.model] ?? 0) + 1;
    }
    if (t.costSource !== undefined) {
      rm.measuredCount += 1;
    } else {
      rm.unmeasuredCount += 1;
    }
  }

  const taskSessionBodies = new Set(
    tasksUnder
      .map((t) => (t.session !== null ? sessionBody(t.session) : null))
      .filter((b): b is string => b !== null),
  );
  let sessionsWithNoTask = 0;
  let unparsableSessionBodies = 0;
  for (const fs of firedSession) {
    if (fs.ts < sinceTs || fs.ts > untilTs) continue;
    const body = sessionBody(fs.sessionId);
    if (body === null) {
      unparsableSessionBodies += 1;
      continue;
    }
    if (!taskSessionBodies.has(body)) sessionsWithNoTask += 1;
  }
  const answeredKeys = new Set(
    firedSession
      .filter((fs) => fs.ts >= sinceTs && fs.ts <= untilTs)
      .map((fs) => `${fs.ts}|${fs.node}|${fs.step}|${fs.task}`),
  );
  const firesWithNoSession = fired.filter(
    (f) =>
      f.ts >= sinceTs &&
      f.ts <= untilTs &&
      !answeredKeys.has(`${f.ts}|${f.node}|${f.step}|${f.task}`),
  ).length;

  return {
    usage: {
      byPullRequest,
      byRole,
      noCostTasks,
      noCostTaskCount: noCostTasks.length,
      totalOmitsNoCostTasks: true,
      sessionsWithNoTask,
      firesWithNoSession,
      unparsableSessionBodies,
    },
    modelsPerRole,
  };
}

export interface BuildRunMeasuresInput {
  readonly state: State;
  readonly node: Node;
  readonly number: number;
  readonly scope: ReadonlySet<string>;
  readonly tasksUnder: readonly Task[];
  readonly pullRequests: readonly string[];
  readonly journalText: string;
  readonly parsed: ParsedRunJournal;
  readonly mergeWatchOpens: readonly MergeWatchLine[];
  readonly firedSession: readonly FiredSessionLine[];
  readonly fired: readonly FiredLine[];
  readonly started: string;
  readonly until: string;
  readonly project: string;
  readonly viewSessionLabel: string;
  readonly settings: MeasureSettings;
}

/** Builds every figure `run_read` adds to its answer for one run
 * (P6-N011, child A outcome): "each with its source and its label." */
export function buildRunMeasures(input: BuildRunMeasuresInput): RunMeasures {
  const scope =
    input.scope.size > 0
      ? input.scope
      : nodeAndDescendants(input.state, input.node.id);
  const { reviewRounds, rework } = reviewRoundsAndRework(
    input.state,
    scope,
    input.started,
  );
  const { usage, modelsPerRole } = usageAndModels(
    input.tasksUnder,
    input.firedSession,
    input.fired,
    input.started,
    input.until,
  );
  return {
    ownerActions: ownerActionsByKind(
      input.journalText,
      input.viewSessionLabel,
      input.started,
      input.until,
    ),
    focus: focusFigure(
      input.parsed.viewFocus,
      input.project,
      input.started,
      input.until,
      input.settings.focus.perDayCap,
    ),
    attentionMinutes: attentionMinutes(
      input.parsed.runAttention,
      input.node.id,
      input.number,
    ),
    pullRequests: pullRequestFigures(
      input.state,
      input.tasksUnder,
      input.pullRequests,
      input.mergeWatchOpens,
      input.parsed.prReverted,
      input.started,
      input.until,
    ),
    reviewRounds,
    rework,
    findingsByKind: findingsByKind(input.tasksUnder),
    findingKinds: input.settings.findingKinds,
    usage,
    modelsPerRole,
  };
}
