/**
 * `flow_set` (P5-N101, child 7, criterion 14) and the service's own
 * reading of a flow's runs: the plan's "5. Ideal flows, and
 * confirming an improvement". Pure, no I/O — mirrors
 * `src/model/projectMeasures.ts`'s own split: `src/stateTools.ts`'s
 * `flows_read` and the view's flows page hand this module the state
 * and the parsed journal lines it needs.
 *
 * The service's run detection is fixed to the small set of flow ids
 * below, `KNOWN_FLOW_KINDS` — the four D606 names first defined, by
 * the id this implementation gives each. A `flow_set` record under
 * another id is kept and shown, but `flowFigures` answers it with a
 * `reason` instead of a number: nothing here infers a flow's own run
 * from the free text of its `steps`.
 */

import type { Decision, Flow, Node, State } from "./schema.js";
import type { FiredSessionLine, TaskOpenLine } from "../fire/ledger.js";
import { NotFoundError, type WriteEvent } from "./store.js";

export interface FlowSetInput {
  flowId: string;
  name: string;
  steps: readonly string[];
  bounds: Flow["bounds"];
  /** Why, in one sentence; goes in the commit and the journal. */
  reason: string;
  session?: string;
}

/** Sets `flowId`'s entry, or replaces it (as `line_set` does a plan
 * line's). Any id matching `FLOW_ID` is accepted: the registry is not
 * limited to the four D606 names, though the service's own run
 * detection answers only those with a figure (`flowFigures`). */
export function setFlow(
  state: State,
  input: FlowSetInput,
): { flow: Flow; event: WriteEvent } {
  const replacing = state.flows?.[input.flowId] !== undefined;
  const flow: Flow = {
    name: input.name,
    steps: [...input.steps],
    bounds: input.bounds,
  };
  state.flows = { ...(state.flows ?? {}), [input.flowId]: flow };
  return {
    flow,
    event: {
      task: null,
      node: null,
      session: input.session ?? null,
      note: `flow_set ${input.flowId} ${replacing ? "replaced" : "set"}: ${input.reason}`,
    },
  };
}

/** The four flow ids D606 defines first, this implementation's own
 * names for them (the plan, "5. Ideal flows"): `decision-answered`
 * (the owner answering an open decision in the view), `task-claimed`
 * (a fired session taking its task), `node-verified` (the owner
 * accepting a verified node), and `feature-delivery` (the owner's
 * broader flow — a small feature from being added to being
 * deployed). */
export const KNOWN_FLOW_KINDS = [
  "decision-answered",
  "task-claimed",
  "node-verified",
  "feature-delivery",
] as const;
export type KnownFlowKind = (typeof KNOWN_FLOW_KINDS)[number];

function isKnownFlowKind(id: string): id is KnownFlowKind {
  return (KNOWN_FLOW_KINDS as readonly string[]).includes(id);
}

/** One run the service saw finish, against a flow's bounds. */
export interface FlowRunObserved {
  readonly steps: number;
  readonly minutes: number;
}

/** One run still going when the figures were read (criterion 14,
 * "shows a run against its bounds while it is still going"). */
export interface FlowRunOngoing {
  readonly node: string | null;
  readonly stepsSoFar: number;
  readonly minutesSoFar: number;
}

export interface FlowDetection {
  readonly closed: readonly FlowRunObserved[];
  readonly ongoing: readonly FlowRunOngoing[];
  /** Runs the service could not see the start of at all (such as a
   * decision closed before `opened` existed): never guessed at, named
   * here instead. */
  readonly excluded: number;
}

function minutesBetween(startTs: string, endTs: string): number {
  return Math.max(0, (Date.parse(endTs) - Date.parse(startTs)) / 60_000);
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1]! + sorted[mid]!) / 2
    : sorted[mid]!;
}

/** `decision-answered`: a decision's own `opened` to `decided` (day
 * granularity, as `decisionWait` reads it). The service sees exactly
 * two touchpoints per decision — its open and its close — so every
 * closed run's `steps` is 2; nothing else about a decision's own wait
 * is recorded per call. A decision with no `opened` field is excluded,
 * never guessed at; one still open is an ongoing run. */
export function detectDecisionAnswered(
  decisions: readonly Decision[],
  nowTs: string,
): FlowDetection {
  const closed: FlowRunObserved[] = [];
  const ongoing: FlowRunOngoing[] = [];
  let excluded = 0;
  for (const d of decisions) {
    if (d.opened === undefined) {
      excluded += 1;
      continue;
    }
    if (d.decided !== null) {
      closed.push({
        steps: 2,
        minutes: minutesBetween(d.opened, `${d.decided}T00:00:00Z`),
      });
    } else {
      ongoing.push({
        node: d.node,
        stepsSoFar: 1,
        minutesSoFar: minutesBetween(d.opened, nowTs),
      });
    }
  }
  return { closed, ongoing, excluded };
}

/** `task-claimed`: a `step-offered` line to the task that claimed it
 * (the same match `offeredStepWait` makes), each bare `fired-session`
 * line in between counted as one extra step the service saw and
 * nothing claimed. An offer with no claim yet is an ongoing run. */
export function detectTaskClaimed(
  stepOffered: readonly { ts: string; node: string }[],
  firedSession: readonly FiredSessionLine[],
  taskOpens: readonly TaskOpenLine[],
  nowTs: string,
): FlowDetection {
  const opensByNode = new Map<string, string[]>();
  for (const t of taskOpens) {
    const list = opensByNode.get(t.node);
    if (list) list.push(t.ts);
    else opensByNode.set(t.node, [t.ts]);
  }
  for (const list of opensByNode.values()) list.sort();
  const firesByNode = new Map<string, string[]>();
  for (const f of firedSession) {
    const list = firesByNode.get(f.node);
    if (list) list.push(f.ts);
    else firesByNode.set(f.node, [f.ts]);
  }
  for (const list of firesByNode.values()) list.sort();

  const closed: FlowRunObserved[] = [];
  const ongoing: FlowRunOngoing[] = [];
  for (const offer of stepOffered) {
    const opens = opensByNode.get(offer.node) ?? [];
    const claim = opens.find((ts) => ts >= offer.ts);
    const fires = (firesByNode.get(offer.node) ?? []).filter(
      (ts) => ts >= offer.ts && (claim === undefined || ts < claim),
    );
    if (claim === undefined) {
      ongoing.push({
        node: offer.node,
        stepsSoFar: 1 + fires.length,
        minutesSoFar: minutesBetween(offer.ts, nowTs),
      });
      continue;
    }
    closed.push({
      steps: 1 + fires.length + 1,
      minutes: minutesBetween(offer.ts, claim),
    });
  }
  return { closed, ongoing, excluded: 0 };
}

/** The `state-written` lines whose own `kind` is one of the four
 * `WriteEventKind` values (`src/model/store.ts`), by the node they
 * named — the owner's own hand actions this detection can see. */
function handActionsByNode(
  journalText: string,
): Map<string, { ts: string; kind: string }[]> {
  const byNode = new Map<string, { ts: string; kind: string }[]>();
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
      typeof rec.ts !== "string" ||
      typeof rec.node !== "string" ||
      typeof rec.kind !== "string"
    ) {
      continue;
    }
    const list = byNode.get(rec.node);
    const entry = { ts: rec.ts, kind: rec.kind };
    if (list) list.push(entry);
    else byNode.set(rec.node, [entry]);
  }
  return byNode;
}

/** `node-verified`: a check node's `verify` task closing `closed` (the
 * service's own `on-green` finish, or the owner's `owner-approves`
 * review) to the parent node reaching `done`; `accept-review`, when
 * seen in between, is one extra step — the owner's own act, not the
 * close. A verify closed with the parent not yet `done` is an ongoing
 * run. */
export function detectNodeVerified(
  nodes: readonly Node[],
  tasks: readonly {
    step: string;
    status: string;
    node: string;
    closed: string | null;
  }[],
  journalText: string,
  nowTs: string,
): FlowDetection {
  const checkParent = new Map<string, string>();
  for (const n of nodes) {
    if (n.kind === "check" && n.parent !== null)
      checkParent.set(n.id, n.parent);
  }
  const nodesById = new Map(nodes.map((n) => [n.id, n]));
  const handActions = handActionsByNode(journalText);

  const closed: FlowRunObserved[] = [];
  const ongoing: FlowRunOngoing[] = [];
  for (const t of tasks) {
    if (t.step !== "verify" || t.status !== "closed" || t.closed === null) {
      continue;
    }
    const parentId = checkParent.get(t.node) ?? t.node;
    const parent = nodesById.get(parentId);
    if (!parent) continue;
    const accepts = (handActions.get(parentId) ?? []).filter(
      (a) => a.kind === "accept-review" && a.ts >= t.closed!,
    );
    if (parent.done !== null) {
      const doneAcceptsBefore = accepts.filter(
        (a) => a.ts <= `${parent.done}T23:59:59Z`,
      ).length;
      closed.push({
        steps: 2 + Math.min(doneAcceptsBefore, 1),
        minutes: minutesBetween(t.closed, `${parent.done}T00:00:00Z`),
      });
    } else {
      ongoing.push({
        node: parentId,
        stepsSoFar: 1 + Math.min(accepts.length, 1),
        minutesSoFar: minutesBetween(t.closed, nowTs),
      });
    }
  }
  return { closed, ongoing, excluded: 0 };
}

/** `feature-delivery`: the owner's own flow (D606), a node's `added`
 * to its `done` — every task of the node, plus `approve-start`,
 * `lift-hold` and `accept-review` seen for it, each one step the
 * service saw. A node added but not yet `done` is an ongoing run. The
 * bound is in minutes; `done` is day-granular (`timestamp` vs `date`,
 * `src/model/schema.ts`), so a *closed* run's minutes is a lower bound
 * only — named in `flowFigures`' own `detail`, never hidden. A node
 * with no `added` field is excluded. */
export function detectFeatureDelivery(
  nodes: readonly Node[],
  tasks: readonly { node: string }[],
  journalText: string,
  nowTs: string,
): FlowDetection {
  const taskCountByNode = new Map<string, number>();
  for (const t of tasks) {
    taskCountByNode.set(t.node, (taskCountByNode.get(t.node) ?? 0) + 1);
  }
  const handActions = handActionsByNode(journalText);
  const OWNER_STEP_KINDS = new Set([
    "approve-start",
    "lift-hold",
    "accept-review",
  ]);

  const closed: FlowRunObserved[] = [];
  const ongoing: FlowRunOngoing[] = [];
  let excluded = 0;
  for (const n of nodes) {
    if (n.kind !== "work") continue;
    if (n.added === undefined) {
      excluded += 1;
      continue;
    }
    const ownerSteps = (handActions.get(n.id) ?? []).filter((a) =>
      OWNER_STEP_KINDS.has(a.kind),
    ).length;
    const steps = (taskCountByNode.get(n.id) ?? 0) + ownerSteps;
    if (n.done !== null) {
      closed.push({
        steps,
        minutes: minutesBetween(n.added, `${n.done}T00:00:00Z`),
      });
    } else {
      ongoing.push({
        node: n.id,
        stepsSoFar: steps,
        minutesSoFar: minutesBetween(n.added, nowTs),
      });
    }
  }
  return { closed, ongoing, excluded };
}

export interface FlowFigureValue {
  readonly value: number | null;
  readonly reason?: string;
}

/** What `flows_read` and the flows page answer for one flow
 * (criterion 14): the share of closed runs inside both bounds, the
 * median steps and minutes against them, and the runs still going.
 * `limit` names, in every answer, that only the service's own calls
 * and the view's actions are counted — never a session's reading or
 * the owner's searching (the plan, part 5). `detail.entries` counts
 * the flow's own improvement entries (its recorded departures),
 * subtracted from adherence's own share, since the service cannot see
 * them for itself. */
export interface FlowFigures {
  readonly flowId: string;
  readonly name: string;
  readonly limit: string;
  readonly bounds: Flow["bounds"];
  readonly adherence: FlowFigureValue & { readonly unit: "share" };
  readonly steps: FlowFigureValue & { readonly unit: "steps" };
  readonly minutes: FlowFigureValue & { readonly unit: "minutes" };
  readonly ongoing: readonly FlowRunOngoing[];
  readonly detail: {
    readonly closedRuns: number;
    readonly excluded: number;
    readonly entries: number;
    readonly minutesIsALowerBoundOnly?: boolean;
  };
}

const LIMIT_TEXT =
  "counts only the steps the service can see — its own calls and the " +
  "view's actions — never a session's reading or the owner's searching";

/** One flow's figures, given the runs its own detector already found
 * (RU-019: a measurement is met by its own result, whichever way it
 * falls) and the open improvement entries attached to it (`flow`). An
 * id outside `KNOWN_FLOW_KINDS` answers with a reason, nothing
 * guessed from `flow.steps`' own text. */
export function flowFigures(
  flowId: string,
  flow: Flow,
  detection: FlowDetection | null,
  entriesForFlow: number,
): FlowFigures {
  const base = {
    flowId,
    name: flow.name,
    limit: LIMIT_TEXT,
    bounds: flow.bounds,
  };
  if (detection === null) {
    const reason = isKnownFlowKind(flowId)
      ? "no run detector matched"
      : `${flowId} is not one of the service's known flow ids (${KNOWN_FLOW_KINDS.join(", ")}); recorded but not read`;
    return {
      ...base,
      adherence: { value: null, unit: "share", reason },
      steps: { value: null, unit: "steps", reason },
      minutes: { value: null, unit: "minutes", reason },
      ongoing: [],
      detail: { closedRuns: 0, excluded: 0, entries: entriesForFlow },
    };
  }
  const { closed, ongoing, excluded } = detection;
  if (closed.length === 0) {
    const reason =
      excluded > 0
        ? `${excluded} run(s) excluded for want of a start the service could see; none finished otherwise`
        : "no run of this flow has finished yet";
    return {
      ...base,
      adherence: { value: null, unit: "share", reason },
      steps: { value: null, unit: "steps", reason },
      minutes: { value: null, unit: "minutes", reason },
      ongoing,
      detail: { closedRuns: 0, excluded, entries: entriesForFlow },
    };
  }
  const inBounds = closed.filter(
    (r) =>
      r.steps <= flow.bounds.maxSteps && r.minutes <= flow.bounds.maxMinutes,
  ).length;
  const denominator = closed.length + entriesForFlow;
  const adherenceValue = denominator > 0 ? inBounds / denominator : null;
  return {
    ...base,
    adherence: { value: adherenceValue, unit: "share" },
    steps: { value: median(closed.map((r) => r.steps)), unit: "steps" },
    minutes: { value: median(closed.map((r) => r.minutes)), unit: "minutes" },
    ongoing,
    detail: {
      closedRuns: closed.length,
      excluded,
      entries: entriesForFlow,
      ...(flowId === "feature-delivery"
        ? { minutesIsALowerBoundOnly: true }
        : {}),
    },
  };
}

export interface BuildFlowFiguresInput {
  readonly state: State;
  readonly journalText: string;
  readonly stepOffered: readonly { ts: string; node: string }[];
  readonly firedSession: readonly FiredSessionLine[];
  readonly taskOpens: readonly TaskOpenLine[];
}

/** `flowFigures` for every flow the state holds (`flows_read`, the
 * flows page): the four known kinds read off their own detector, any
 * other id answered with a reason. */
export function buildAllFlowFigures(
  input: BuildFlowFiguresInput,
  nowTs: string,
): FlowFigures[] {
  const { state } = input;
  if (!state.flows) return [];
  const entriesByFlow = new Map<string, number>();
  for (const e of state.improvements ?? []) {
    if (e.flow === undefined) continue;
    entriesByFlow.set(e.flow, (entriesByFlow.get(e.flow) ?? 0) + 1);
  }
  const detectionFor = (flowId: string): FlowDetection | null => {
    switch (flowId) {
      case "decision-answered":
        return detectDecisionAnswered(state.decisions, nowTs);
      case "task-claimed":
        return detectTaskClaimed(
          input.stepOffered,
          input.firedSession,
          input.taskOpens,
          nowTs,
        );
      case "node-verified":
        return detectNodeVerified(
          state.nodes,
          state.tasks,
          input.journalText,
          nowTs,
        );
      case "feature-delivery":
        return detectFeatureDelivery(
          state.nodes,
          state.tasks,
          input.journalText,
          nowTs,
        );
      default:
        return null;
    }
  };
  return Object.entries(state.flows).map(([flowId, flow]) =>
    flowFigures(
      flowId,
      flow,
      detectionFor(flowId),
      entriesByFlow.get(flowId) ?? 0,
    ),
  );
}

/** Refuses an entry naming a flow id the state does not hold
 * (`improvement_add`'s own `flow`): a key is never implied for a flow
 * that was never set. */
export function requireFlowExists(state: State, flowId: string): void {
  if (state.flows?.[flowId] === undefined) {
    throw new NotFoundError(
      `refused: no flow ${flowId}. Nothing was committed.`,
    );
  }
}
