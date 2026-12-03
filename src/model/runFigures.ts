/**
 * A run's figures (P6-N011, child A): everything `run_read` answers
 * beside the run's bounds — the owner's attention, the pull-request
 * and review counts, findings by kind, and usage by pull request and
 * by role — each traced to its source and reduced, only as far as its
 * own answer budget requires, the way `src/model/claimEnvelope.ts`
 * reduces the claim's envelope. Pure: every read is already parsed and
 * handed in; no I/O here.
 */

import { ANSWER_BUDGETS, answerBytes } from "./answerBudgets.js";
import type { MeasureSettings } from "./measureSettings.js";
import type {
  FiredLine,
  FiredSessionLine,
  StateWrittenLine,
} from "../fire/ledger.js";
import { sessionBody } from "../fire/ledger.js";
import type { MergeWatchLine } from "../fire/ledger.js";
import type {
  PrRevertedLine,
  RunAttentionLine,
  ViewFocusLine,
} from "./runLedger.js";
import type { State, Task } from "./schema.js";

const VIEW_SESSION = "the owner, in the view";

export interface RunFiguresInput {
  readonly state: State;
  readonly nodeId: string;
  readonly number: number;
  /** The run's own node and every node beneath it. */
  readonly scope: ReadonlySet<string>;
  /** The tasks under the run, already bounded to its scope and to
   * `opened >= windowStart` (the same list `run_read` already answers
   * as `tasks`). */
  readonly tasksUnder: readonly Task[];
  /** The distinct pull requests those tasks name (the same list
   * `run_read` already answers as `pullRequests`). */
  readonly pullRequests: readonly string[];
  readonly windowStart: string;
  /** The run's end, or null while it is still open: the figures sum
   * up to "now" in that case. */
  readonly windowEnd: string | null;
  readonly settings: MeasureSettings;
  readonly stateWritten: readonly StateWrittenLine[];
  readonly viewFocus: readonly ViewFocusLine[];
  readonly runAttention: readonly RunAttentionLine[];
  readonly prReverted: readonly PrRevertedLine[];
  readonly mergeWatchOpens: readonly MergeWatchLine[];
  readonly fired: readonly FiredLine[];
  readonly firedSession: readonly FiredSessionLine[];
}

interface TokenTotals {
  in: number;
  out: number;
  cacheRead: number;
  cacheWrite: number;
}

function zeroTokens(): TokenTotals {
  return { in: 0, out: 0, cacheRead: 0, cacheWrite: 0 };
}

function addTokens(into: TokenTotals, task: Task): void {
  into.in += task.tokens.in ?? 0;
  into.out += task.tokens.out ?? 0;
  into.cacheRead += task.tokens.cacheRead ?? 0;
  into.cacheWrite += task.tokens.cacheWrite ?? 0;
}

export interface UsageRow {
  tokens: TokenTotals;
  models: string[];
  noCostTasks: string[];
}

export interface RunFigures {
  attention: {
    actions:
      | { total: number; byKind: Record<string, number>; label: "estimate" }
      | { total: null; byKind: null; label: "estimate"; reason: string };
    focus:
      | {
          seconds: number;
          posts: number;
          capped: boolean;
          label: "estimate";
        }
      | {
          seconds: null;
          posts: null;
          capped: null;
          label: "estimate";
          reason: string;
        };
    minutes: number | null;
  };
  pullRequests: {
    opened: number;
    merged: { count: number; source: string };
    held: { count: number; source: string };
    reverted: { count: number; source: string };
  };
  review: {
    rounds: { total: number; byNode: Record<string, number> };
    rework: { total: number; byNode: Record<string, number> };
  };
  findings: { total: number; byKind: Record<string, number> };
  usage: {
    byPullRequest: Array<{ pr: string } & UsageRow>;
    byRole: Array<{ role: string } & UsageRow>;
    noCostNote: string;
    sessionsThatOpenedNoTask: {
      count: number;
      unparsable: number;
      fireWithNoSession: number;
    };
  };
  modelsByRole: Array<{
    role: string;
    models: Record<string, number>;
    nullModel: number;
  }>;
  measure: { findingKinds: readonly string[] };
  shortened?: string[];
}

function inWindow(ts: string, start: string, end: string | null): boolean {
  return ts >= start && (end === null || ts <= end);
}

function roleOf(task: Task): string {
  return task.role ?? "none";
}

function usageRow(tasks: readonly Task[]): UsageRow {
  const tokens = zeroTokens();
  const models = new Set<string>();
  const noCostTasks: string[] = [];
  for (const t of tasks) {
    addTokens(tokens, t);
    if (t.model !== null) models.add(t.model);
    if (t.costSource === undefined) noCostTasks.push(t.id);
  }
  return { tokens, models: [...models], noCostTasks };
}

/** The attention figures, each null with a reason when the run has no
 * line of its own kind (parent plan, criterion 1: "never zero"). */
function attentionFigures(input: RunFiguresInput): RunFigures["attention"] {
  const written = input.stateWritten.filter(
    (w) =>
      w.session === VIEW_SESSION &&
      inWindow(w.ts, input.windowStart, input.windowEnd),
  );
  const actions: RunFigures["attention"]["actions"] =
    written.length === 0
      ? {
          total: null,
          byKind: null,
          label: "estimate",
          reason: "no state-written line from the view in this run",
        }
      : {
          total: written.length,
          byKind: written.reduce<Record<string, number>>((acc, w) => {
            const key = w.kind ?? "other";
            acc[key] = (acc[key] ?? 0) + 1;
            return acc;
          }, {}),
          label: "estimate",
        };

  const focusLines = input.viewFocus.filter((f) =>
    inWindow(f.ts, input.windowStart, input.windowEnd),
  );
  let focus: RunFigures["attention"]["focus"];
  if (focusLines.length === 0) {
    focus = {
      seconds: null,
      posts: null,
      capped: null,
      label: "estimate",
      reason: "no view-focus line in this run",
    };
  } else {
    const seconds = focusLines.reduce((sum, f) => sum + f.seconds, 0);
    const byDay = new Map<string, number>();
    for (const f of focusLines) {
      const day = f.ts.slice(0, 10);
      byDay.set(day, (byDay.get(day) ?? 0) + 1);
    }
    const capped = [...byDay.values()].some(
      (count) => count >= input.settings.focus.perDayCap,
    );
    focus = { seconds, posts: focusLines.length, capped, label: "estimate" };
  }

  const attentionLines = input.runAttention
    .filter((a) => a.node === input.nodeId && a.number === input.number)
    .sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0));
  const minutes = attentionLines[attentionLines.length - 1]?.minutes ?? null;

  return { actions, focus, minutes };
}

function pullRequestFigures(
  input: RunFiguresInput,
): RunFigures["pullRequests"] {
  const prs = new Set(input.pullRequests);
  const merged = new Set(
    input.mergeWatchOpens
      .filter(
        (m) =>
          prs.has(m.pr) && inWindow(m.ts, input.windowStart, input.windowEnd),
      )
      .map((m) => m.pr),
  );

  const prNode = new Map<string, string>();
  for (const t of input.tasksUnder) {
    if (t.pr !== null && !prNode.has(t.pr)) prNode.set(t.pr, t.node);
  }
  let heldCount = 0;
  for (const pr of prs) {
    const nodeId = prNode.get(pr);
    const node = nodeId
      ? input.state.nodes.find((n) => n.id === nodeId)
      : undefined;
    if (!node || node.stage === "done") continue;
    const openDecisions = input.state.decisions.some(
      (d) => d.node === node.id && d.chosen === null,
    );
    if (node.hold !== null || openDecisions) heldCount += 1;
  }

  const reverted = new Set(
    input.prReverted
      .filter((r) => input.scope.has(r.node) && prs.has(r.pr))
      .map((r) => r.pr),
  );

  return {
    opened: prs.size,
    merged: {
      count: merged.size,
      source: "merge-watch lines; a merge made by hand writes none",
    },
    held: {
      count: heldCount,
      source: "point-in-time, at the answer's commit",
    },
    reverted: { count: reverted.size, source: "the owner's mark, in the view" },
  };
}

function reviewFigures(input: RunFiguresInput): RunFigures["review"] {
  const roundsByNode: Record<string, number> = {};
  for (const t of input.tasksUnder) {
    if (t.step !== "verify") continue;
    const checkNode = input.state.nodes.find((n) => n.id === t.node);
    if (!checkNode || checkNode.kind !== "check" || checkNode.parent === null) {
      continue;
    }
    roundsByNode[checkNode.parent] = (roundsByNode[checkNode.parent] ?? 0) + 1;
  }
  const roundsTotal = Object.values(roundsByNode).reduce((a, b) => a + b, 0);

  const reworkByNode: Record<string, number> = {};
  for (const t of input.tasksUnder) {
    if (t.step !== "execute" || t.opened === null) continue;
    const checkNode = input.state.nodes.find(
      (n) => n.parent === t.node && n.kind === "check",
    );
    if (!checkNode) continue;
    // The most recent verify closed before this execute task opened
    // (never from `tasksUnder` alone: that triggering verify can
    // predate the run's own window): a rework task is the one that
    // follows a failed round, not every later execute task once any
    // round has ever failed.
    const priorVerifies = input.state.tasks
      .filter(
        (v) =>
          v.node === checkNode.id &&
          v.step === "verify" &&
          v.closed !== null &&
          v.closed < t.opened!,
      )
      .sort((a, b) =>
        a.closed! < b.closed! ? -1 : a.closed! > b.closed! ? 1 : 0,
      );
    const lastVerify = priorVerifies[priorVerifies.length - 1];
    if (lastVerify?.status === "blocked") {
      reworkByNode[t.node] = (reworkByNode[t.node] ?? 0) + 1;
    }
  }
  const reworkTotal = Object.values(reworkByNode).reduce((a, b) => a + b, 0);

  return {
    rounds: { total: roundsTotal, byNode: roundsByNode },
    rework: { total: reworkTotal, byNode: reworkByNode },
  };
}

function findingsFigures(input: RunFiguresInput): RunFigures["findings"] {
  const byKind: Record<string, number> = {};
  let total = 0;
  for (const t of input.tasksUnder) {
    if (t.step !== "verify") continue;
    for (const f of t.findings ?? []) {
      byKind[f.kind] = (byKind[f.kind] ?? 0) + 1;
      total += 1;
    }
  }
  return { total, byKind };
}

function usageFigures(input: RunFiguresInput): RunFigures["usage"] {
  const byPullRequest = input.pullRequests.map((pr) => ({
    pr,
    ...usageRow(input.tasksUnder.filter((t) => t.pr === pr)),
  }));

  const roles = new Set(input.tasksUnder.map(roleOf));
  const byRole = [...roles].map((role) => ({
    role,
    ...usageRow(input.tasksUnder.filter((t) => roleOf(t) === role)),
  }));

  const openedBodies = new Set(
    input.tasksUnder
      .map((t) => (t.session ? sessionBody(t.session) : null))
      .filter((b): b is string => b !== null),
  );
  const firedSessionInWindow = input.firedSession.filter((fs) =>
    inWindow(fs.ts, input.windowStart, input.windowEnd),
  );
  let noTask = 0;
  let unparsable = 0;
  for (const fs of firedSessionInWindow) {
    const body = sessionBody(fs.sessionId);
    if (body === null) {
      unparsable += 1;
    } else if (!openedBodies.has(body)) {
      noTask += 1;
    }
  }
  const firedInWindow = input.fired.filter((f) =>
    inWindow(f.ts, input.windowStart, input.windowEnd),
  );
  const fireWithNoSession = firedInWindow.filter(
    (f) =>
      !input.firedSession.some(
        (fs) =>
          fs.ts === f.ts &&
          fs.node === f.node &&
          fs.step === f.step &&
          fs.task === f.task,
      ),
  ).length;

  return {
    byPullRequest,
    byRole,
    noCostNote:
      "a total that omits the named tasks with no measured cost is a floor",
    sessionsThatOpenedNoTask: {
      count: noTask,
      unparsable,
      fireWithNoSession,
    },
  };
}

function modelsByRoleFigures(
  input: RunFiguresInput,
): RunFigures["modelsByRole"] {
  const roles = new Set(input.tasksUnder.map(roleOf));
  return [...roles].map((role) => {
    const tasks = input.tasksUnder.filter((t) => roleOf(t) === role);
    const models: Record<string, number> = {};
    let nullModel = 0;
    for (const t of tasks) {
      if (t.model === null) {
        nullModel += 1;
      } else {
        models[t.model] = (models[t.model] ?? 0) + 1;
      }
    }
    return { role, models, nullModel };
  });
}

/** The run's figures, unreduced: every source named, nothing cut yet. */
export function buildRunFigures(input: RunFiguresInput): RunFigures {
  return {
    attention: attentionFigures(input),
    pullRequests: pullRequestFigures(input),
    review: reviewFigures(input),
    findings: findingsFigures(input),
    usage: usageFigures(input),
    modelsByRole: modelsByRoleFigures(input),
    measure: { findingKinds: input.settings.findingKinds },
  };
}

/**
 * Reduces `figures` in the specification's fixed order, only as far as
 * `budgetBytes` still requires (P6-N011, F7, child A criterion 10):
 * the named tasks with no measured cost, then the per-node rework
 * rows, then the per-pull-request rows. The budget is measured over
 * the figures block alone, not the rest of `run_read`'s answer
 * (`src/model/answerBudgets.ts`, `runFigures`). Mirrors
 * `src/model/claimEnvelope.ts`'s own `applyStage` pattern.
 */
export function reduceRunFigures(
  figures: RunFigures,
  budgetBytes: number = ANSWER_BUDGETS.runFigures.bytes!,
): RunFigures {
  let result: RunFigures = figures;
  const shortened: string[] = [];

  const overBudget = (): number => answerBytes(result) - budgetBytes;

  const applyStage = (mutate: () => RunFigures, message: string): void => {
    if (overBudget() <= 0) return;
    const beforeBytes = answerBytes(result);
    const next = mutate();
    if (answerBytes(next) < beforeBytes) shortened.push(message);
    result = next;
  };

  applyStage(
    () => ({
      ...result,
      usage: {
        ...result.usage,
        byPullRequest: result.usage.byPullRequest.map((row) => ({
          ...row,
          noCostTasks: [],
        })),
        byRole: result.usage.byRole.map((row) => ({ ...row, noCostTasks: [] })),
      },
    }),
    "usage: the named tasks with no measured cost dropped from each row; their count stands in tasks' own records",
  );
  applyStage(
    () => ({
      ...result,
      review: {
        ...result.review,
        rework: { total: result.review.rework.total, byNode: {} },
      },
    }),
    "review: the rework's per-node rows dropped; the total stands",
  );
  applyStage(
    () => ({
      ...result,
      usage: { ...result.usage, byPullRequest: [] },
    }),
    "usage: the per-pull-request rows dropped; read them per task with plan_read",
  );

  if (shortened.length > 0) result = { ...result, shortened };
  return result;
}
