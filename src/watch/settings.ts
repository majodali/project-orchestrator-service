/**
 * The watch tier's settings: `orchestration/orchestrator.json`'s
 * `watch` section, read from the coordinating repository (P5-N033,
 * "The settings"), the same file `src/fire/settings.ts` reads its own
 * `fire` section from.
 *
 * Absent, malformed, or `enabled` anything but `true` all parse to
 * the disabled settings: `watch_set` is refused and no event path
 * posts a comment until the owner's setup exists (D336, criterion 14).
 */

export interface WatchSettings {
  readonly enabled: boolean;
  /** The cap on wake comments posted in a day (criterion 5). */
  readonly perDayCap: number;
}

/** The service's own default, chosen with no documented maximum to
 * clamp against (nothing about posting a comment is rate-limited by
 * the routines endpoint fire/settings.ts guards against): a
 * conservative ceiling that still covers ordinary use once the owner
 * turns the tier on. */
export const DEFAULT_WATCH_PER_DAY_CAP = 50;

export const DISABLED_WATCH_SETTINGS: WatchSettings = {
  enabled: false,
  perDayCap: DEFAULT_WATCH_PER_DAY_CAP,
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

/** Parses `orchestration/orchestrator.json`'s text into the watch
 * settings, or the disabled defaults when `text` is `null` (the file
 * does not exist yet), is not valid JSON, or carries no `watch`
 * section. Never throws. */
export function parseWatchSettings(text: string | null): WatchSettings {
  if (text === null) return DISABLED_WATCH_SETTINGS;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return DISABLED_WATCH_SETTINGS;
  }
  if (!isRecord(raw)) return DISABLED_WATCH_SETTINGS;
  const watch = raw.watch;
  if (!isRecord(watch)) return DISABLED_WATCH_SETTINGS;
  return {
    enabled: watch.enabled === true,
    perDayCap: positiveOrDefault(watch.perDayCap, DEFAULT_WATCH_PER_DAY_CAP),
  };
}
