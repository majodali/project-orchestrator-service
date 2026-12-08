/**
 * The task deadline's own settings: `orchestration/orchestrator.json`'s
 * `taskLiveness` section (P2-N271, specification §2), read the same
 * way `src/triager/settings.ts` reads its own section of the same
 * file: never throws, a positive number or the default for each key,
 * `enabled` strictly `true`.
 *
 * `enabled` defaults **false** when the section, the file, or the key
 * itself is absent, so a project that has not opted in keeps the
 * 24-hour rule it has today and no state file and no test fixture
 * changes meaning (specification §2).
 */

export interface TaskLivenessSettings {
  readonly enabled: boolean;
  /** A node with no `estimateMinutes` uses this many minutes. */
  readonly defaultEstimateMinutes: number;
  /** The window is the estimate times this factor (no integer by
   * nature — specification, finding 4: 1.5 is admitted). */
  readonly estimateFactor: number;
  /** The window is floored at this many minutes. */
  readonly minQuietMinutes: number;
  /** A reported ETA's own grace, in minutes, added to it. */
  readonly etaGraceMinutes: number;
  /** A report within this many minutes of the last one commits
   * nothing. */
  readonly minReportMinutes: number;
}

export const DEFAULT_ESTIMATE_MINUTES = 30;
export const DEFAULT_ESTIMATE_FACTOR = 2;
export const DEFAULT_MIN_QUIET_MINUTES = 20;
export const DEFAULT_ETA_GRACE_MINUTES = 10;
export const DEFAULT_MIN_REPORT_MINUTES = 5;

export const DISABLED_TASK_LIVENESS_SETTINGS: TaskLivenessSettings = {
  enabled: false,
  defaultEstimateMinutes: DEFAULT_ESTIMATE_MINUTES,
  estimateFactor: DEFAULT_ESTIMATE_FACTOR,
  minQuietMinutes: DEFAULT_MIN_QUIET_MINUTES,
  etaGraceMinutes: DEFAULT_ETA_GRACE_MINUTES,
  minReportMinutes: DEFAULT_MIN_REPORT_MINUTES,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function positiveOrDefault(value: unknown, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return fallback;
  }
  return value;
}

/** Parses `orchestration/orchestrator.json`'s text into the task
 * deadline's settings, or the disabled defaults when `text` is
 * `null` (the file does not exist yet), is not valid JSON, or carries
 * no `taskLiveness` section. Never throws: a malformed settings file
 * leaves the rule off rather than crashing the write it followed. */
export function parseTaskLivenessSettings(
  text: string | null,
): TaskLivenessSettings {
  if (text === null) return DISABLED_TASK_LIVENESS_SETTINGS;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return DISABLED_TASK_LIVENESS_SETTINGS;
  }
  if (!isRecord(raw)) return DISABLED_TASK_LIVENESS_SETTINGS;
  const section = raw.taskLiveness;
  if (!isRecord(section)) return DISABLED_TASK_LIVENESS_SETTINGS;

  return {
    enabled: section.enabled === true,
    defaultEstimateMinutes: positiveOrDefault(
      section.defaultEstimateMinutes,
      DEFAULT_ESTIMATE_MINUTES,
    ),
    estimateFactor: positiveOrDefault(
      section.estimateFactor,
      DEFAULT_ESTIMATE_FACTOR,
    ),
    minQuietMinutes: positiveOrDefault(
      section.minQuietMinutes,
      DEFAULT_MIN_QUIET_MINUTES,
    ),
    etaGraceMinutes: positiveOrDefault(
      section.etaGraceMinutes,
      DEFAULT_ETA_GRACE_MINUTES,
    ),
    minReportMinutes: positiveOrDefault(
      section.minReportMinutes,
      DEFAULT_MIN_REPORT_MINUTES,
    ),
  };
}
