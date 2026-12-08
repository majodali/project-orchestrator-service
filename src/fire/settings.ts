/**
 * The fire settings: `orchestration/orchestrator.json`'s `fire`
 * section, read from the coordinating repository (P2-N048, design 2).
 * Identifiers and secret names live in git; a secret's own value never
 * does (src/fire/secrets.ts reads that at runtime).
 *
 * Absent, malformed, or `enabled` anything but `true` all parse to the
 * same disabled settings: the whole path stays off until the owner's
 * setup (docs/plans/p2-n046-service-fired-sessions.md, "What the owner
 * sets up") has written a real section and turned it on (criterion 8).
 */

export type FireRole = "planner" | "implementer" | "reviewer";

/** A repository's fire targets: the three roles, plus
 * `reviewer-higher` (P6-N009, child A2) — a higher review's own
 * trigger, on a stronger model, read exactly as the three roles are:
 * absent, malformed or wrongly typed reads as whatever fallback the
 * caller uses, and throws nothing. */
export type FireTargetKey = FireRole | "reviewer-higher";

const FIRE_ROLES: readonly FireRole[] = ["planner", "implementer", "reviewer"];
const FIRE_TARGET_KEYS: readonly FireTargetKey[] = [
  ...FIRE_ROLES,
  "reviewer-higher",
];

export interface FireTaskRef {
  /** The scheduled task's identifier, prefixed `trig_` despite the
   * documentation's own parameter name ("routine_id"). */
  readonly trig: string;
  /** The name (not ARN) of the AWS Secrets Manager secret holding this
   * task's per-routine bearer token. */
  readonly secret: string;
}

export interface FireSettings {
  readonly enabled: boolean;
  /** Minutes to wait before firing the same node and step again
   * (reused from the settings file's top-level field, the same one
   * the retired orchestrator session's watcher read). */
  readonly checkAfterMinutes: number;
  /** This deployment's own cap, already clamped to the documented
   * platform maximum (`DOCUMENTED_PER_TASK_HOURLY_CAP`): the service
   * never asks the settings file to raise it past what the endpoint
   * itself enforces. */
  readonly perTaskHourlyCap: number;
  readonly perAccountHourlyCap: number;
  /** The account-wide cap across a rolling day, counted from the
   * journal's `fired` lines the same way the hourly caps are (design
   * 4: "so a fault cannot spend the subscription"). The endpoint
   * documents no daily limit, so this is the service's own ceiling,
   * not a clamp against a documented maximum. */
  readonly perAccountDailyCap: number;
  /** repository -> target -> the scheduled task firing that target's
   * work in that repository: the three roles, and `reviewer-higher`
   * for a higher review's own trigger (P6-N009, child A2). A
   * repository or target missing here has no scheduled task
   * configured; an offer that needs one is reported to the owner, not
   * fired (design 2) — `reviewer-higher` instead falls back to
   * `reviewer`, read at the fire (`src/fire/decide.ts`). */
  readonly repositories: ReadonlyMap<
    string,
    Partial<Record<FireTargetKey, FireTaskRef>>
  >;
}

/** The hourly caps the `/fire` endpoint documents
 * (platform.claude.com/docs/en/api/claude-code/routines-fire, "Rate
 * limits", read 2026-11-24): 30 fires an hour for one scheduled task,
 * shared with **Run now**, and 100 an hour for the account. The
 * service's own settings may set a lower cap; never a higher one. */
export const DOCUMENTED_PER_TASK_HOURLY_CAP = 30;
export const DOCUMENTED_PER_ACCOUNT_HOURLY_CAP = 100;

/** The service's own default daily ceiling (design 4): nothing the
 * endpoint documents clamps this one, so the default is chosen to sit
 * well under the two hourly caps compounded over a day while still
 * covering ordinary use. */
export const DEFAULT_PER_ACCOUNT_DAILY_CAP = 200;

const DEFAULT_CHECK_AFTER_MINUTES = 45;

export const DISABLED_FIRE_SETTINGS: FireSettings = {
  enabled: false,
  checkAfterMinutes: DEFAULT_CHECK_AFTER_MINUTES,
  perTaskHourlyCap: DOCUMENTED_PER_TASK_HOURLY_CAP,
  perAccountHourlyCap: DOCUMENTED_PER_ACCOUNT_HOURLY_CAP,
  perAccountDailyCap: DEFAULT_PER_ACCOUNT_DAILY_CAP,
  repositories: new Map(),
};

function clampToDocumented(value: unknown, documentedMax: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return documentedMax;
  }
  return Math.min(value, documentedMax);
}

/** A positive number from the settings file, or the service's own
 * default when absent or invalid: used for the daily cap, which has
 * no documented maximum to clamp against. */
function positiveOrDefault(value: unknown, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return fallback;
  }
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Parses `orchestration/orchestrator.json`'s text into the fire
 * settings, or the disabled defaults when `text` is `null` (the file
 * does not exist yet), is not valid JSON, or carries no `fire`
 * section. Never throws: a malformed settings file leaves firing off
 * rather than crashing the write it followed. */
export function parseFireSettings(text: string | null): FireSettings {
  if (text === null) return DISABLED_FIRE_SETTINGS;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return DISABLED_FIRE_SETTINGS;
  }
  if (!isRecord(raw)) return DISABLED_FIRE_SETTINGS;

  const checkAfterMinutes =
    typeof raw.checkAfterMinutes === "number" && raw.checkAfterMinutes > 0
      ? raw.checkAfterMinutes
      : DEFAULT_CHECK_AFTER_MINUTES;

  const fire = raw.fire;
  if (!isRecord(fire)) {
    return { ...DISABLED_FIRE_SETTINGS, checkAfterMinutes };
  }

  const enabled = fire.enabled === true;
  const perTaskHourlyCap = clampToDocumented(
    fire.perTaskHourlyCap,
    DOCUMENTED_PER_TASK_HOURLY_CAP,
  );
  const perAccountHourlyCap = clampToDocumented(
    fire.perAccountHourlyCap,
    DOCUMENTED_PER_ACCOUNT_HOURLY_CAP,
  );
  const perAccountDailyCap = positiveOrDefault(
    fire.perAccountDailyCap,
    DEFAULT_PER_ACCOUNT_DAILY_CAP,
  );

  const repositories = new Map<
    string,
    Partial<Record<FireTargetKey, FireTaskRef>>
  >();
  if (isRecord(fire.repositories)) {
    for (const [repository, rolesRaw] of Object.entries(fire.repositories)) {
      if (!isRecord(rolesRaw)) continue;
      const roles: Partial<Record<FireTargetKey, FireTaskRef>> = {};
      for (const role of FIRE_TARGET_KEYS) {
        const entry = rolesRaw[role];
        if (!isRecord(entry)) continue;
        const { trig, secret } = entry;
        if (
          typeof trig === "string" &&
          trig.length > 0 &&
          typeof secret === "string" &&
          secret.length > 0
        ) {
          roles[role] = { trig, secret };
        }
      }
      repositories.set(repository, roles);
    }
  }

  return {
    enabled,
    checkAfterMinutes,
    perTaskHourlyCap,
    perAccountHourlyCap,
    perAccountDailyCap,
    repositories,
  };
}
