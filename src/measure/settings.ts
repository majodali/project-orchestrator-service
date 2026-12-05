/**
 * What a run measures' own settings: `orchestration/orchestrator.json`'s
 * `measure` section (P6-N011, child A), read the same way
 * `src/fire/settings.ts`, `src/watch/settings.ts` and
 * `src/triager/settings.ts` read their own sections of the same file.
 *
 * Absent, malformed, or wrongly typed all parse to the defaults: the
 * finding kinds D452 fixed, the focus tier off, its bucket and daily
 * cap, and the owner's attention bound.
 */

export const DEFAULT_FINDING_KINDS = [
  "criterion-unmet",
  "defect",
  "test-gap",
  "process",
  "documentation",
  "cost",
] as const;

export const DEFAULT_FOCUS_BUCKET_MINUTES = 15;
export const DEFAULT_FOCUS_PER_DAY_CAP = 40;
export const DEFAULT_ATTENTION_MAX_MINUTES = 10_080;

export interface MeasureSettings {
  readonly findingKinds: readonly string[];
  readonly focus: {
    readonly enabled: boolean;
    readonly bucketMinutes: number;
    readonly perDayCap: number;
  };
  readonly attention: {
    readonly maxMinutes: number;
  };
}

export const DEFAULT_MEASURE_SETTINGS: MeasureSettings = {
  findingKinds: DEFAULT_FINDING_KINDS,
  focus: {
    enabled: false,
    bucketMinutes: DEFAULT_FOCUS_BUCKET_MINUTES,
    perDayCap: DEFAULT_FOCUS_PER_DAY_CAP,
  },
  attention: {
    maxMinutes: DEFAULT_ATTENTION_MAX_MINUTES,
  },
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
  if (!Array.isArray(value) || value.length === 0) return fallback;
  if (!value.every((v) => typeof v === "string" && v.length > 0)) {
    return fallback;
  }
  return value;
}

/** Parses `orchestration/orchestrator.json`'s text into the measure
 * settings, or the defaults when `text` is `null` (the file does not
 * exist yet), is not valid JSON, or carries no `measure` section.
 * Never throws. */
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
  const focus = isRecord(measure.focus) ? measure.focus : {};
  const attention = isRecord(measure.attention) ? measure.attention : {};
  return {
    findingKinds: stringArrayOrDefault(
      measure.findingKinds,
      DEFAULT_FINDING_KINDS,
    ),
    focus: {
      enabled: focus.enabled === true,
      bucketMinutes: positiveOrDefault(
        focus.bucketMinutes,
        DEFAULT_FOCUS_BUCKET_MINUTES,
      ),
      perDayCap: positiveOrDefault(focus.perDayCap, DEFAULT_FOCUS_PER_DAY_CAP),
    },
    attention: {
      maxMinutes: positiveOrDefault(
        attention.maxMinutes,
        DEFAULT_ATTENTION_MAX_MINUTES,
      ),
    },
  };
}
