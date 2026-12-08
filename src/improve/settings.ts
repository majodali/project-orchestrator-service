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
 * instead (the specification's refinement 6 gives the review's own
 * `reviewParent` the same shape; child 6 adds it to this section).
 * `orchestratorProject` has no default either (P5-N101, child 10,
 * criterion 16): absent, an entry `about: "orchestrator"` stays only
 * in this project's own list, naming the gap the same way
 * `causeParent` does.
 */

import { NODE_ID } from "../model/schema.js";
import { parseProjectId } from "../projects.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export interface ImproveSettings {
  readonly causeParent: string | null;
  /** The project an entry `about: "orchestrator"` is copied into,
   * `owner/repo`; null absent or malformed. */
  readonly orchestratorProject: string | null;
}

export const DEFAULT_IMPROVE_SETTINGS: ImproveSettings = {
  causeParent: null,
  orchestratorProject: null,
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
  const orchestratorProject =
    typeof improve.orchestratorProject === "string" &&
    parseProjectId(improve.orchestratorProject)
      ? improve.orchestratorProject
      : null;
  return { causeParent, orchestratorProject };
}
