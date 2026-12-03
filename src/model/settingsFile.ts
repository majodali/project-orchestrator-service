/**
 * `orchestration/orchestrator.json`'s own path and read (P6-N011, F9):
 * the fire settings (`src/fire/settings.ts`), the watch settings
 * (`src/watch/settings.ts`) and the measure settings
 * (`src/model/measureSettings.ts`) are three sections of the one file,
 * read from the project's own, coordinating repository. Before this
 * module the path was declared three times (`src/fire/run.ts`,
 * `src/watch/run.ts`, `src/watch/tools.ts`); every reader now reads it
 * from here.
 */

import type { CommitReader } from "../planRegister/registerFetcher.js";
import { GithubFetchError } from "../planRegister/registerFetcher.js";

export const SETTINGS_PATH = "orchestration/orchestrator.json";

/** `orchestration/orchestrator.json`'s raw text at `sha`, or null when
 * the file does not exist yet there. Never throws on a missing file;
 * any other read failure is the caller's to handle. */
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
