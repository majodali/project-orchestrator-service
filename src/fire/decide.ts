/**
 * The fire decision (P2-N048, design 1, 3 and 4): pure, synchronous,
 * no I/O — `src/fire/run.ts` reads the state, the settings and the
 * journal and hands them here, then carries out whatever this
 * decides. Kept separate so the three no-fire rules and the two caps
 * are each testable without a store, a secret or a network call
 * (mirrors `plugin/scripts/lib/orchestrate.ts`'s own split in the
 * coordinating repository).
 *
 * Recovery after a report (P2-N082). A node fired twice since its
 * last close with no task opened is reported to the owner
 * (`too-many-attempts`), and the open decision gates it meanwhile: no
 * further fire can reach it. Closing that decision — "acknowledge" or
 * "fire it by hand with Run now" — restarts the node's count at the
 * moment the answer committed, the same as a task close does, so the
 * next write's fire check can fire it again rather than finding the
 * same two stale fires and reporting it right back. Two further bare
 * fires after that restart open one new report, the same way the
 * first one did. The one difference between the two answers: the
 * write that closes the decision with "fire it by hand with Run now"
 * does not itself fire the node, because the owner said they would —
 * every write after that one is unaffected.
 */

import {
  candidates,
  isHigherReview,
  repositoryForStep,
} from "../model/loop.js";
import type { Node, State, Step } from "../model/schema.js";
import {
  answeredFires,
  lastCloseTimestamp,
  type DecisionCloseLine,
  type Fire429Line,
  type FireNoSessionLine,
  type FiredLine,
  type FiredSessionLine,
  type TaskOpenLine,
} from "./ledger.js";
import type {
  FireRole,
  FireSettings,
  FireTargetKey,
  FireTaskRef,
} from "./settings.js";

/** At most two fires leave one write (criterion 5). */
export const MAX_FIRES_PER_WRITE = 2;

export interface FireAttempt {
  readonly node: Node;
  readonly step: Step;
  readonly role: FireRole;
  readonly repository: string;
  readonly ref: FireTaskRef;
  /** The target actually fired, when the node is a higher review's
   * check node (P6-N009, child A2): `reviewer-higher` when that
   * target is configured for `repository`, or `reviewer` naming the
   * fallback when it is not. Absent for an ordinary fire, whose
   * target is always `role`. */
  readonly higherReviewTarget?: FireTargetKey;
}

export type ReportReason = "no-task-configured" | "too-many-attempts";

export interface FireReport {
  readonly node: Node;
  readonly reason: ReportReason;
  readonly detail: string;
}

/** The start of the question a report opens as a decision — only
 * `too-many-attempts` ever does (`no-task-configured` is logged, never
 * a decision: see `src/fire/run.ts`). Shared with `decide.ts`'s own
 * recovery rule, which needs to recognise such a decision's closing by
 * its question, not only by its reason. */
export const REPORT_QUESTION_PREFIX: Record<ReportReason, string> = {
  "no-task-configured": "Fire: no scheduled task is configured",
  "too-many-attempts": "Fire: too many bare attempts",
};

/** The two answers a too-many-attempts report offers the owner. The
 * second used to read "fire it by hand with Run now" — Run now is a
 * button in the Claude app, not in the view (node P5-N100's own note,
 * the case behind D577/P2-N247): it now names the view's own "Fire
 * again" button and the node whose panel holds it (criterion 5) —
 * the panel node, never the hidden check child itself, since a check
 * node carries no panel of its own. */
export const ACKNOWLEDGE_ANSWER = "acknowledge";
export const RUN_NOW_PREFIX = "press ";
export const RUN_NOW_SUFFIX = "'s Fire again button in the view";

/** The node whose panel carries a step's firing and its "Fire again"
 * button (criterion 5): the node itself, or, for a check node, the
 * node it verifies — a check node is hidden from the tree and the
 * view gives it no panel of its own (node P5-N088). */
export function panelNodeIdOf(node: Node): string {
  return node.kind === "check" ? (node.parent ?? node.id) : node.id;
}

export function runNowAnswerFor(panelNodeId: string): string {
  return `${RUN_NOW_PREFIX}${panelNodeId}${RUN_NOW_SUFFIX}`;
}

export interface FirePlan {
  readonly attempts: readonly FireAttempt[];
  readonly reports: readonly FireReport[];
}

const NO_PLAN: FirePlan = { attempts: [], reports: [] };

/**
 * The latest moment a closed too-many-attempts report on this node
 * restarted its count (criterion 1), read from the journal's own
 * `decision_close` line for each such decision — a decision's
 * `decided` field holds only a date, which could sit before or after
 * other fires the same day and either miss a stale fire or double
 * count one already reported, so the exact commit the journal records
 * is what this reads instead.
 *
 * Returns null when no such report has closed yet, or — defensively,
 * since every `decision_close` commits its journal line in the same
 * atomic write as the decision itself, so this should not happen —
 * when a closed report's line cannot be found there. Either way the
 * count then stays exactly as it stood before that report closed: no
 * restart, which never double counts a fire and never fires the node
 * on a guessed boundary, at the cost of leaving it gated until some
 * other close occurs.
 */
function lastReportClosingTimestamp(
  state: State,
  decisionCloses: readonly DecisionCloseLine[],
  nodeId: string,
): string | null {
  const prefix = REPORT_QUESTION_PREFIX["too-many-attempts"];
  const reportIds = new Set(
    state.decisions
      .filter(
        (d) =>
          d.node === nodeId &&
          d.chosen !== null &&
          d.question.startsWith(prefix),
      )
      .map((d) => d.id),
  );
  let latest: string | null = null;
  for (const dc of decisionCloses) {
    if (!reportIds.has(dc.decisionId)) continue;
    if (latest === null || dc.ts > latest) latest = dc.ts;
  }
  return latest;
}

/** The later of two timestamps, either of which may be absent. */
function laterOf(a: string | null, b: string | null): string | null {
  if (a === null) return b;
  if (b === null) return a;
  return a > b ? a : b;
}

/**
 * True when this round's own trigger was the owner closing a
 * too-many-attempts report on `node` with "fire it by hand with Run
 * now" (criterion 4): the service does not fire the node on that one
 * write, because the owner said they would. `lastDecisionClose` is
 * null on every later round, once some other write's line follows it
 * in the journal, so the suppression never outlives that single
 * write.
 */
function suppressedByHandOff(
  node: Node,
  state: State,
  lastDecisionClose: DecisionCloseLine | null,
): boolean {
  if (lastDecisionClose === null) return false;
  if (lastDecisionClose.node !== node.id) return false;
  if (lastDecisionClose.chosen !== runNowAnswerFor(panelNodeIdOf(node)))
    return false;
  const decision = state.decisions.find(
    (d) => d.id === lastDecisionClose.decisionId,
  );
  return (
    decision !== undefined &&
    decision.question.startsWith(REPORT_QUESTION_PREFIX["too-many-attempts"])
  );
}

/** The latest `Retry-After` deadline recorded for a scheduled task,
 * across every `fire-429` line, or undefined when none stands. */
function retryAfterOf(
  fire429: readonly Fire429Line[],
  trig: string,
): string | undefined {
  let latest: string | undefined;
  for (const line of fire429) {
    if (line.task !== trig) continue;
    if (latest === undefined || line.retryAfter > latest)
      latest = line.retryAfter;
  }
  return latest;
}

/**
 * What to fire and what to report, given the state a write just
 * produced, the settings, the journal's ledger lines, and the time.
 * Candidates come from `candidates(state)` in tree order, the same
 * order `task_next` offers them in, so a fire session and a session
 * pulling by hand race for the same first node rather than two
 * different ones.
 */
export function decideFires(
  state: State,
  settings: FireSettings,
  fired: readonly FiredLine[],
  fire429: readonly Fire429Line[],
  now: Date,
  decisionCloses: readonly DecisionCloseLine[] = [],
  lastDecisionClose: DecisionCloseLine | null = null,
  firedSession: readonly FiredSessionLine[] = [],
  taskOpens: readonly TaskOpenLine[] = [],
  fireNoSession: readonly FireNoSessionLine[] = [],
  /** Node identifiers a reached budget stops (P6-N010, criterion 7):
   * the budgeted node itself and its descendants, never anywhere
   * else. Fires nothing under one, reports nothing, and leaves its
   * open tasks untouched — the run and its one decision are
   * `src/fire/budgetRun.ts`'s own concern, not this plan's. */
  stoppedUnder: ReadonlySet<string> = new Set(),
): FirePlan {
  if (!settings.enabled) return NO_PLAN;

  const answered = answeredFires(firedSession, taskOpens);

  const attempts: FireAttempt[] = [];
  const reports: FireReport[] = [];
  const nowIso = now.toISOString();
  const hourAgo = new Date(now.getTime() - 3600_000).toISOString();
  const dayAgo = new Date(now.getTime() - 24 * 3600_000).toISOString();

  // Running counts: two attempts accepted in the same plan still
  // respect the hourly and daily caps against each other, not just
  // against the journal as it stood before this write.
  let perAccountHourlyCount = fired.filter((f) => f.ts > hourAgo).length;
  let perAccountDailyCount = fired.filter((f) => f.ts > dayAgo).length;
  const perTaskCount = new Map<string, number>();
  for (const f of fired) {
    if (f.ts <= hourAgo) continue;
    perTaskCount.set(f.task, (perTaskCount.get(f.task) ?? 0) + 1);
  }

  for (const candidate of candidates(state)) {
    if (attempts.length >= MAX_FIRES_PER_WRITE) break;
    if (stoppedUnder.has(candidate.node.id)) continue;
    // candidates() only ever answers a step from STEP_ROLES, whose
    // three values are exactly FireRole's.
    const role = candidate.role as FireRole;
    const repository = repositoryForStep(candidate.node, candidate.step, state);
    // A higher review's verify fires through its own `reviewer-higher`
    // target first, falling back to `reviewer` when none is configured
    // (P6-N009, child A2, criteria 10 and 11): read exactly as the
    // other targets are, never throwing.
    const higherReview =
      candidate.step === "verify" && isHigherReview(candidate.node, state);
    let ref: FireTaskRef | undefined;
    let higherReviewTarget: FireTargetKey | undefined;
    if (higherReview) {
      ref = settings.repositories.get(repository)?.["reviewer-higher"];
      higherReviewTarget = ref !== undefined ? "reviewer-higher" : "reviewer";
      if (ref === undefined)
        ref = settings.repositories.get(repository)?.[role];
    } else {
      ref = settings.repositories.get(repository)?.[role];
    }
    if (ref === undefined) {
      reports.push({
        node: candidate.node,
        reason: "no-task-configured",
        detail: `no scheduled task is configured for ${role} in ${repository}`,
      });
      continue;
    }

    const retryAfter = retryAfterOf(fire429, ref.trig);
    if (retryAfter !== undefined && retryAfter > nowIso) continue;

    const since = laterOf(
      lastCloseTimestamp(state, candidate.node.id),
      lastReportClosingTimestamp(state, decisionCloses, candidate.node.id),
    );
    const pairFired = fired.filter(
      (f) =>
        f.node === candidate.node.id &&
        f.step === candidate.step &&
        (since === null || f.ts > since),
    );
    // Only the fires whose session claimed nothing count toward the
    // report (design 3); the delay below still reads `pairFired`
    // whole, answered or not (F4).
    const pairBare = pairFired.filter(
      (f) => !answered.has(`${f.ts}|${f.node}|${f.step}|${f.task}`),
    );
    // A bare fire whose own call already told us no session would ever
    // claim it (`fire-no-session`, P2-N154) needs no waiting time: there
    // is nothing left to wait for (criterion 3). Every other bare fire
    // counts toward the report only once `checkAfterMinutes` have passed
    // since it (criterion 1) — until then its session still has its
    // waiting time to open a task, so the pair neither reports nor fires
    // again.
    const hasNoSessionLine = (f: FiredLine): boolean =>
      fireNoSession.some(
        (ns) =>
          ns.ts === f.ts &&
          ns.node === f.node &&
          ns.step === f.step &&
          ns.task === f.task,
      );
    const minutesSince = (ts: string): number =>
      (now.getTime() - new Date(ts).getTime()) / 60_000;
    const stillWaiting = pairBare.some(
      (f) =>
        !hasNoSessionLine(f) && minutesSince(f.ts) < settings.checkAfterMinutes,
    );
    if (stillWaiting) continue;
    const countableBare = pairBare.filter(
      (f) =>
        hasNoSessionLine(f) || minutesSince(f.ts) >= settings.checkAfterMinutes,
    );
    if (countableBare.length >= 2) {
      reports.push({
        node: candidate.node,
        reason: "too-many-attempts",
        detail: `${candidate.node.id} ${candidate.step} has been fired twice since its last close with no task opened by the sessions those fires started`,
      });
      continue;
    }
    if (pairFired.length > 0) {
      const latestTs = pairFired.reduce(
        (latest, f) => (f.ts > latest ? f.ts : latest),
        pairFired[0]!.ts,
      );
      const minutesSinceLastFire = minutesSince(latestTs);
      if (minutesSinceLastFire < settings.checkAfterMinutes) continue;
    }

    if (suppressedByHandOff(candidate.node, state, lastDecisionClose)) continue;

    if ((perTaskCount.get(ref.trig) ?? 0) >= settings.perTaskHourlyCap)
      continue;
    if (perAccountHourlyCount >= settings.perAccountHourlyCap) continue;
    if (perAccountDailyCount >= settings.perAccountDailyCap) continue;

    attempts.push({
      node: candidate.node,
      step: candidate.step,
      role,
      repository,
      ref,
      ...(higherReviewTarget !== undefined ? { higherReviewTarget } : {}),
    });
    perTaskCount.set(ref.trig, (perTaskCount.get(ref.trig) ?? 0) + 1);
    perAccountHourlyCount += 1;
    perAccountDailyCount += 1;
  }

  return { attempts, reports };
}
