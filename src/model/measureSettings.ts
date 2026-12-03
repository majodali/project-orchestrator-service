/**
 * The measure settings: `orchestration/orchestrator.json`'s `measure`
 * section (P6-N011, "The setting"), read the same way the fire and
 * watch sections are (`src/fire/settings.ts`, `src/watch/settings.ts`),
 * through the one shared path and reader (`src/model/settingsFile.ts`,
 * F9). Absent, malformed or wrongly typed reads as the defaults,
 * never throwing.
 */

export interface FocusSettings {
  /** Off as shipped (D336's precedent, F2's cost): with it false the
   * page's header carries no post path and the route refuses a post. */
  readonly enabled: boolean;
  /** Minutes of visible time the live page accumulates before it
   * posts (and again on hide). */
  readonly bucketMinutes: number;
  /** The cap on `view-focus` lines posted in a day; past it a post is
   * refused, answered capped. */
  readonly perDayCap: number;
}

export interface AttentionSettings {
  /** The largest figure the owner's attention form accepts, in
   * minutes; one above it is refused. */
  readonly maxMinutes: number;
}

export interface MeasureSettings {
  /** The finding kinds a verify close's findings may draw from
   * (D452). */
  readonly findingKinds: readonly string[];
  readonly focus: FocusSettings;
  readonly attention: AttentionSettings;
}

/** D452's six: the default set of finding kinds, chosen because a
 * reviewer here reports against criteria and none of the six is
 * `other` collecting what no measure can read. */
export const DEFAULT_FINDING_KINDS: readonly string[] = [
  "criterion-unmet",
  "defect",
  "test-gap",
  "process",
  "documentation",
  "cost",
];

const DEFAULT_FOCUS_BUCKET_MINUTES = 15;
const DEFAULT_FOCUS_PER_DAY_CAP = 40;
/** A week, in minutes (the planner's own call, recorded rather than
 * asked: docs/specs/p6-n011-what-a-run-measures.md, Asks). */
const DEFAULT_ATTENTION_MAX_MINUTES = 10_080;

export const DEFAULT_MEASURE_SETTINGS: MeasureSettings = {
  findingKinds: DEFAULT_FINDING_KINDS,
  focus: {
    enabled: false,
    bucketMinutes: DEFAULT_FOCUS_BUCKET_MINUTES,
    perDayCap: DEFAULT_FOCUS_PER_DAY_CAP,
  },
  attention: { maxMinutes: DEFAULT_ATTENTION_MAX_MINUTES },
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

function stringArrayOrDefault(
  value: unknown,
  fallback: readonly string[],
): readonly string[] {
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    !value.every((v) => typeof v === "string" && v.length > 0)
  ) {
    return fallback;
  }
  return value as string[];
}

/** Parses `orchestration/orchestrator.json`'s text into the measure
 * settings, or the defaults when `text` is `null` (the file does not
 * exist yet), is not valid JSON, or carries no `measure` section, or
 * any one field is absent, malformed or wrongly typed — each field
 * falls back on its own, independently of the others. Never throws. */
export function parseMeasureSettings(text: string | null): MeasureSettings {
  if (text === null) return DEFAULT_MEASURE_SETTINGS;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return DEFAULT_MEASURE_SETTINGS;
  }
  if (!isRecord(raw)) return DEFAULT_MEASURE_SETTINGS;
  const measure = raw.measure;
  if (!isRecord(measure)) return DEFAULT_MEASURE_SETTINGS;

  const findingKinds = stringArrayOrDefault(
    measure.findingKinds,
    DEFAULT_FINDING_KINDS,
  );

  const focusRaw = measure.focus;
  const focus: FocusSettings = isRecord(focusRaw)
    ? {
        enabled: focusRaw.enabled === true,
        bucketMinutes: positiveOrDefault(
          focusRaw.bucketMinutes,
          DEFAULT_FOCUS_BUCKET_MINUTES,
        ),
        perDayCap: positiveOrDefault(
          focusRaw.perDayCap,
          DEFAULT_FOCUS_PER_DAY_CAP,
        ),
      }
    : DEFAULT_MEASURE_SETTINGS.focus;

  const attentionRaw = measure.attention;
  const attention: AttentionSettings = isRecord(attentionRaw)
    ? {
        maxMinutes: positiveOrDefault(
          attentionRaw.maxMinutes,
          DEFAULT_ATTENTION_MAX_MINUTES,
        ),
      }
    : DEFAULT_MEASURE_SETTINGS.attention;

  return { findingKinds, focus, attention };
}
