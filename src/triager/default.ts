/**
 * Production wiring for `runTriagerCheck` (P5-N044), the same split
 * `src/fire/default.ts` uses for the fire check: no tool registration
 * ever has to touch AWS or network configuration directly, and a test
 * supplies its own `TriagerRuntime` instead of this one. The fire
 * call and the secret read are the fire tier's own (`src/fire/
 * client.ts`, `src/fire/secrets.ts`): one scheduled-task fire
 * endpoint, shared by every role and by the triager alike.
 */

import { getDefaultCommitReader } from "../planRegister/defaultFetcher.js";
import { fireRoutine } from "../fire/client.js";
import { getFireToken } from "../fire/secrets.js";
import type { TriagerRuntime } from "./run.js";

export function defaultTriagerRuntime(
  project: { owner: string; repo: string },
  now: () => Date,
): TriagerRuntime {
  return {
    settingsReader: getDefaultCommitReader(project.owner, project.repo),
    getToken: (secretName) => getFireToken(secretName),
    fire: fireRoutine,
    now,
  };
}
