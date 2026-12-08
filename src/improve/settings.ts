/**
 * The continual-improvement loop's own settings: `orchestration/
 * orchestrator.json`'s `improve` section (P5-N101, child 5), read the
 * same way `src/fire/settings.ts`, `src/watch/settings.ts`,
 * `src/triager/settings.ts` and `src/measure/settings.ts` read their
 * own sections of the same file.
 *
 * Absent, malformed or wrongly typed all parse to the defaults.
 * `causeParent` has no default: absent, `improvement_group` proposes
 * no node for a repeat cause, naming the gap in its own answer
 * instead. `reviewParent` (P5-N101, child 6; the specification's
 * refinement 6) has no default either: absent, `review_due_check`
 * adds no review node for a due review and warns, naming the
 * project. `reviewIntervalDays` defaults to 7. `orchestratorProject`
 * has no default either (P5-N101, child 10, criterion 16): absent,
 * an entry `about: "orchestrator"` stays only in this project's own
 * list, naming the gap the same way `causeParent` does.
 * `minimumPerCell` defaults to 3 (P5-N121, child 2, criterion 10):
 * the fewest work nodes a lead-time-by-level cell needs before it
 * answers a median rather than null with a reason (RU-019).
 */

import { NODE_ID } from "../model/schema.js";
import { parseProjectId } from "../projects.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The weekly review's own default interval, days (the specification's
 * refinement 6). */
export const DEFAULT_REVIEW_INTERVAL_DAYS = 7;

/** The lead-time-by-level cells' own default minimum (P5-N121, child
 * 2, criterion 10). */
export const DEFAULT_MINIMUM_PER_CELL = 3;

export interface ImproveSettings {
  readonly causeParent: string | null;
  /** The node a due review is proposed under (P5-N101, child 6); null
   * when the project has not set one, in which case a due review
   * proposes no node and `review_due_check` warns, naming the
   * project. */
  readonly reviewParent: string | null;
  /** Days after the last review closed before the next is due;
   * defaults to `DEFAULT_REVIEW_INTERVAL_DAYS`. */
  readonly reviewIntervalDays: number;
  /** The project an entry `about: "orchestrator"` is copied into,
   * `owner/repo`; null absent or malformed. */
  readonly orchestratorProject: string | null;
  /** The fewest work nodes a lead-time-by-level cell needs before
   * `measures_read`'s `leadTime` answers a median rather than null
   * with a reason (P5-N121, child 2, criterion 9); defaults to
   * `DEFAULT_MINIMUM_PER_CELL`. */
  readonly minimumPerCell: number;
}

export const DEFAULT_IMPROVE_SETTINGS: ImproveSettings = {
  causeParent: null,
  reviewParent: null,
  reviewIntervalDays: DEFAULT_REVIEW_INTERVAL_DAYS,
  orchestratorProject: null,
  minimumPerCell: DEFAULT_MINIMUM_PER_CELL,
};

export function parseImproveSettings(text: string | null): ImproveSettings {
  if (text === null) return DEFAULT_IMPROVE_SETTINGS;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return DEFAULT_IMPROVE_SETTINGS;
  }
  if (!isRecord(raw)) return DEFAULT_IMPROVE_SETTINGS;
  const improve = raw.improve;
  if (!isRecord(improve)) return DEFAULT_IMPROVE_SETTINGS;
  const causeParent =
    typeof improve.causeParent === "string" && NODE_ID.test(improve.causeParent)
      ? improve.causeParent
      : null;
  const reviewParent =
    typeof improve.reviewParent === "string" &&
    NODE_ID.test(improve.reviewParent)
      ? improve.reviewParent
      : null;
  const reviewIntervalDays =
    typeof improve.reviewIntervalDays === "number" &&
    Number.isFinite(improve.reviewIntervalDays) &&
    improve.reviewIntervalDays > 0
      ? improve.reviewIntervalDays
      : DEFAULT_REVIEW_INTERVAL_DAYS;
  const orchestratorProject =
    typeof improve.orchestratorProject === "string" &&
    parseProjectId(improve.orchestratorProject)
      ? improve.orchestratorProject
      : null;
  const minimumPerCell =
    typeof improve.minimumPerCell === "number" &&
    Number.isFinite(improve.minimumPerCell) &&
    improve.minimumPerCell > 0
      ? improve.minimumPerCell
      : DEFAULT_MINIMUM_PER_CELL;
  return {
    causeParent,
    reviewParent,
    reviewIntervalDays,
    orchestratorProject,
    minimumPerCell,
  };
}
