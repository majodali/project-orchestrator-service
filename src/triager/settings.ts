/**
 * The triager's own settings: `orchestration/orchestrator.json`'s
 * `triager` section (P5-N033/P5-N044, "The settings"), read from the
 * coordinating repository the same way `src/fire/settings.ts` and
 * `src/watch/settings.ts` read their own sections of the same file.
 *
 * Absent, malformed, or `enabled` anything but `true` all parse to
 * the disabled settings: the service fires no triager and every
 * `decision_close` under `mayClose` is refused until the owner's
 * setup (O1, O2) exists and turns it on (D336, criterion 14).
 *
 * Editing the triager's own stored prompt is the owner's alone
 * (D238); this file holds only what the service itself reads to
 * decide *when* to fire it and *which* decisions it may close — never
 * the prompt's text.
 */

/** The seven general events the triager fires on (P5-N033, "The
 * triager", §2, widened at P5-N052 and at P2-N211): a decision opened
 * for the owner; a second failed verification in a row on one node; a
 * failed (or unread) post-merge check (P2-N080); a fire report
 * (P2-N048); work remaining with nothing on offer and no task open;
 * the highlights panel gone stale while the plan has moved on; an open
 * task gone quiet (P2-N211 — unlike the other six, also raised by
 * `task_check_quiet`, the triager's own hourly-timer evaluator, never
 * only the write path). */
export const TRIAGER_EVENTS = [
  "decision-opened",
  "second-failed-verification",
  "post-merge-check-failed",
  "fire-report",
  "stalled",
  "highlights-stale",
  "task-quiet",
] as const;
export type TriagerEvent = (typeof TRIAGER_EVENTS)[number];

function isTriagerEvent(value: unknown): value is TriagerEvent {
  return (
    typeof value === "string" &&
    (TRIAGER_EVENTS as readonly string[]).includes(value)
  );
}

export interface TriagerTaskRef {
  /** The scheduled task's identifier, prefixed `trig_`. */
  readonly trig: string;
  /** The name (not ARN) of the AWS Secrets Manager secret holding
   * this task's per-routine bearer token. */
  readonly secret: string;
}

export interface TriagerSettings {
  readonly enabled: boolean;
  /** The suppression interval (D335): at most one API-triggered fire
   * in this many minutes, whatever the mix of events behind it. */
  readonly minIntervalMinutes: number;
  /** The triager's own daily cap on fires, counted from the journal
   * the same way the fire tier's caps are. */
  readonly perDayCap: number;
  /** `claude-haiku-5-5` (D335). Not read by the service's own fire
   * decision — the scheduled task is created on that model by the
   * owner (O1) — but kept here so the settings file is the one place
   * naming it, for the runbook and the view to read back. */
  readonly model: string;
  /** Which of the six events this deployment fires on; every one
   * named in the specification by default. */
  readonly events: readonly TriagerEvent[];
  /** The allowed-close list (D334): decision kinds the triager may
   * close on its own. Starts empty; widening it is the owner's alone
   * (plan, "The owner's actions", O3). */
  readonly mayClose: readonly string[];
  /** The quiet-task condition's own minutes (P2-N211, criterion 1):
   * an open task with no task, node or decision write under it, by its
   * session, for this many minutes is quiet (a pull request's own
   * commits are not read here — see the pull request for why). Nested
   * beside the triager's other settings rather than a new top-level
   * key (criterion 5): `orchestration/orchestrator.json` only
   * validates `triager` as an object, never its own fields. */
  readonly quietMinutes: number;
  /** The triager's own scheduled task, or null when none is
   * configured: firing is then logged, never a decision (mirrors
   * `src/fire/run.ts`'s `no-task-configured`). */
  readonly task: TriagerTaskRef | null;
}

export const DEFAULT_TRIAGER_MIN_INTERVAL_MINUTES = 60;
export const DEFAULT_TRIAGER_PER_DAY_CAP = 48;
export const DEFAULT_TRIAGER_MODEL = "claude-haiku-5-5";
export const DEFAULT_TRIAGER_QUIET_MINUTES = 45;

export const DISABLED_TRIAGER_SETTINGS: TriagerSettings = {
  enabled: false,
  minIntervalMinutes: DEFAULT_TRIAGER_MIN_INTERVAL_MINUTES,
  perDayCap: DEFAULT_TRIAGER_PER_DAY_CAP,
  model: DEFAULT_TRIAGER_MODEL,
  events: TRIAGER_EVENTS,
  mayClose: [],
  task: null,
  quietMinutes: DEFAULT_TRIAGER_QUIET_MINUTES,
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

function stringOrDefault(value: unknown, fallback: string): string {
  return typeof value === "string" && value.length > 0 ? value : fallback;
}

/** Parses `orchestration/orchestrator.json`'s text into the triager's
 * settings, or the disabled defaults when `text` is `null` (the file
 * does not exist yet), is not valid JSON, or carries no `triager`
 * section. Never throws: a malformed settings file leaves the
 * triager off rather than crashing the write it followed. */
export function parseTriagerSettings(text: string | null): TriagerSettings {
  if (text === null) return DISABLED_TRIAGER_SETTINGS;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return DISABLED_TRIAGER_SETTINGS;
  }
  if (!isRecord(raw)) return DISABLED_TRIAGER_SETTINGS;
  const triager = raw.triager;
  if (!isRecord(triager)) return DISABLED_TRIAGER_SETTINGS;

  const enabled = triager.enabled === true;
  const minIntervalMinutes = positiveOrDefault(
    triager.minIntervalMinutes,
    DEFAULT_TRIAGER_MIN_INTERVAL_MINUTES,
  );
  const perDayCap = positiveOrDefault(
    triager.perDayCap,
    DEFAULT_TRIAGER_PER_DAY_CAP,
  );
  const model = stringOrDefault(triager.model, DEFAULT_TRIAGER_MODEL);

  const events = Array.isArray(triager.events)
    ? triager.events.filter(isTriagerEvent)
    : [];
  const resolvedEvents = events.length > 0 ? events : TRIAGER_EVENTS;

  const mayClose = Array.isArray(triager.mayClose)
    ? triager.mayClose.filter((k): k is string => typeof k === "string")
    : [];

  const quietMinutes = positiveOrDefault(
    triager.quietMinutes,
    DEFAULT_TRIAGER_QUIET_MINUTES,
  );

  let task: TriagerTaskRef | null = null;
  const { trig, secret } = triager;
  if (
    typeof trig === "string" &&
    trig.length > 0 &&
    typeof secret === "string" &&
    secret.length > 0
  ) {
    task = { trig, secret };
  }

  return {
    enabled,
    minIntervalMinutes,
    perDayCap,
    model,
    events: resolvedEvents,
    mayClose,
    task,
    quietMinutes,
  };
}
