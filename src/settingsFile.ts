/**
 * The one path and reader every settings section shares:
 * `orchestration/orchestrator.json`, read from the project's own,
 * coordinating repository (`fire`, `watch`, `triager` and now
 * `measure` all live in this one file). `src/fire/run.ts`,
 * `src/triager/run.ts`, `src/watch/run.ts` and `src/watch/tools.ts`
 * each declared this path and this read themselves (P6-N011,
 * finding F9); this module is the one they collapse onto.
 */

import { GithubFetchError } from "./planRegister/registerFetcher.js";
import type { CommitReader } from "./planRegister/registerFetcher.js";

export const SETTINGS_PATH = "orchestration/orchestrator.json";

/** `orchestration/orchestrator.json`'s raw text at one commit, or
 * null when the file does not exist there. Never throws past a
 * missing-file 404. */
export async function readSettingsText(
  reader: CommitReader,
  sha: string,
): Promise<string | null> {
  try {
    return await reader.readFileAtSha(sha, SETTINGS_PATH);
  } catch (err) {
    if (err instanceof GithubFetchError && err.status === 404) return null;
    throw err;
  }
}
