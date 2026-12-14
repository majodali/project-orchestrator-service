/**
 * `decision_close`'s fourth authority (`approvedBy`, P2-N300;
 * docs/specs/p2-n300-standing-decision-closes.md): a session closes a
 * decision by citing the standing decision that allows it, with
 * neither `task` nor `ownerInstruction`. This module holds the
 * settings reader (§1) and the checks against the cited decision, the
 * pause and the close's own `chosen` (§2, §3) — all of it pure, so
 * `src/stateTools.ts`'s `decision_close` handler can call it with the
 * state and settings text it already has in hand, no I/O of its own.
 */

import { cut } from "./decisionSummary.js";
import { DECISION_ID, type Decision, type State } from "./schema.js";
import { NotFoundError } from "./store.js";

export interface StandingCloses {
  readonly citable: readonly string[];
  readonly resumedAfter: readonly string[];
}

/** D749: the citable set with no owner edit at all — D423 and D704,
 * the two decisions the trial itself produced. */
export const DEFAULT_STANDING_CLOSES: StandingCloses = {
  citable: ["D423", "D704"],
  resumedAfter: [],
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isDecisionIdArray(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.every((v) => typeof v === "string" && DECISION_ID.test(v))
  );
}

function parseDecisionIdArray(
  value: unknown,
  key: "citable" | "resumedAfter",
): string[] {
  if (!isDecisionIdArray(value)) {
    throw new NotFoundError(
      `refused: orchestration/orchestrator.json's standingCloses.${key} is ${JSON.stringify(value)}; must be an array of decision identifiers. Nothing was committed.`,
    );
  }
  return value;
}

/** Parses `orchestration/orchestrator.json`'s text into the standing
 * closes settings, the way `parseMergeRuleSetting` (src/model/loop.ts)
 * reads `mergeRule` — the one authority reader that throws rather than
 * defaulting (RU-013): a caller that cannot resolve a real answer must
 * not guess one. The defaults answer an absent file or a file with no
 * `standingCloses` section (D749); `standingCloses` present but not an
 * object, or either key present and not an array of decision
 * identifiers, is refused naming the key and what was found — the
 * close does not fall back to the defaults, so an owner whose edit did
 * not take learns that, rather than have the service quietly cite a
 * set they did not write. A close carrying no `approvedBy` never calls
 * this, so a malformed section changes no existing close's behaviour. */
export function parseStandingCloses(text: string | null): StandingCloses {
  if (text === null) return DEFAULT_STANDING_CLOSES;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw new NotFoundError(
      `orchestration/orchestrator.json is not JSON: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (!isRecord(raw)) {
    throw new NotFoundError(
      "orchestration/orchestrator.json is not a JSON object",
    );
  }
  const section = raw.standingCloses;
  if (section === undefined) return DEFAULT_STANDING_CLOSES;
  if (!isRecord(section)) {
    throw new NotFoundError(
      `refused: orchestration/orchestrator.json's standingCloses is ${JSON.stringify(section)}; must be an object. Nothing was committed.`,
    );
  }
  const citable =
    section.citable === undefined
      ? DEFAULT_STANDING_CLOSES.citable
      : parseDecisionIdArray(section.citable, "citable");
  const resumedAfter =
    section.resumedAfter === undefined
      ? DEFAULT_STANDING_CLOSES.resumedAfter
      : parseDecisionIdArray(section.resumedAfter, "resumedAfter");
  return { citable, resumedAfter };
}

/** D750: whether a decision the owner closed (`answeredBy: "view"`,
 * or `ownerWords` set) reversed some earlier close made under
 * `approvedBy`, with the owner not yet naming that reversal's
 * replacement in `standingCloses.resumedAfter` — the state every
 * citing close is refused in, until the owner resumes it. */
function pausedBy(
  state: State,
  settings: StandingCloses,
): { reversed: Decision; replacement: Decision } | null {
  for (const reversed of state.decisions) {
    if (!reversed.approvedBy || !reversed.replacedBy) continue;
    const replacement = state.decisions.find(
      (d) => d.id === reversed.replacedBy,
    );
    if (!replacement) continue;
    const ownerClosed =
      replacement.answeredBy === "view" ||
      (replacement.ownerWords !== null && replacement.ownerWords !== undefined);
    if (!ownerClosed) continue;
    if (settings.resumedAfter.includes(replacement.id)) continue;
    return { reversed, replacement };
  }
  return null;
}

/** Everything a `decision_close` carrying `approvedBy` must pass,
 * after the call's one-authority check (`src/stateTools.ts`) and the
 * settings parse above: the pause, then the cited decision's five
 * tests, then that the close itself carries no `standing: true`, then
 * that `chosen` is character-identical to the decision being closed's
 * own `default` — in that order (the specification §3), each refusal
 * naming the identifiers involved, with nothing committed. Throws on
 * the first failure; returns nothing on success. */
export function checkApprovedByClose(
  state: State,
  input: {
    decisionId: string;
    approvedBy: string;
    chosen: string;
    standing?: boolean;
  },
  settings: StandingCloses,
): void {
  const paused = pausedBy(state, settings);
  if (paused) {
    throw new NotFoundError(
      `refused: closes under a standing decision are paused: ${paused.reversed.id}, closed under ${paused.reversed.approvedBy}, was replaced by ${paused.replacement.id}, which you closed. To resume, name ${paused.replacement.id} in orchestration/orchestrator.json's standingCloses.resumedAfter. Nothing was committed.`,
    );
  }

  const cited = state.decisions.find((d) => d.id === input.approvedBy);
  if (!cited) {
    throw new NotFoundError(
      `refused: approvedBy names ${input.approvedBy}, which is not a decision. Nothing was committed.`,
    );
  }
  if (cited.chosen === null) {
    throw new NotFoundError(
      `refused: approvedBy names ${input.approvedBy}, which is still open; a close under a standing decision needs a closed one. Nothing was committed.`,
    );
  }
  if (cited.standing !== true) {
    throw new NotFoundError(
      `refused: approvedBy names ${input.approvedBy}, which is not standing; only a precedent may be cited. Nothing was committed.`,
    );
  }
  if (cited.replacedBy) {
    throw new NotFoundError(
      `refused: approvedBy names ${input.approvedBy}, which is replaced by ${cited.replacedBy}, which governs. Nothing was committed.`,
    );
  }
  if (!settings.citable.includes(input.approvedBy)) {
    throw new NotFoundError(
      `refused: approvedBy names ${input.approvedBy}, which is outside the citable set (${settings.citable.join(", ")}). Nothing was committed.`,
    );
  }

  if (input.standing === true) {
    throw new NotFoundError(
      `refused: a close under ${input.approvedBy} may not carry standing: true; a session does not mint a precedent under one. Nothing was committed.`,
    );
  }

  const beingClosed = state.decisions.find((d) => d.id === input.decisionId);
  if (!beingClosed) {
    throw new NotFoundError(`no decision ${input.decisionId}`);
  }
  if (beingClosed.default === null) {
    throw new NotFoundError(
      `refused: ${input.decisionId} carries no default; a close under ${input.approvedBy} chooses the decision's own default, so this decision comes to the owner. Nothing was committed.`,
    );
  }
  if (input.chosen !== beingClosed.default) {
    throw new NotFoundError(
      `refused: a close under ${input.approvedBy} must choose the decision's own default. chosen is ${JSON.stringify(cut(input.chosen))}; ${input.decisionId}'s default is ${JSON.stringify(cut(beingClosed.default))}. Nothing was committed.`,
    );
  }
}
