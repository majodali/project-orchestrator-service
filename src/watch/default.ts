/**
 * Production wiring for `runWatchCheck`/`runPullRequestWatchCheck`
 * (P5-N043), the same split `src/fire/default.ts` uses for the fire
 * check: no tool registration ever has to touch AWS or network
 * configuration directly, and a test supplies its own `WatchRuntime`
 * instead of this one. The mailbox comment client is the same one
 * `wake_mailbox_probe` uses (`src/wake/default.ts`): a mailbox lives
 * in whichever repository names it, not necessarily this deployment's
 * configured project.
 */

import { getDefaultCommitReader } from "../planRegister/defaultFetcher.js";
import { getDefaultMailboxComments } from "../wake/default.js";
import type { WatchRuntime } from "./run.js";

export function defaultWatchRuntime(
  project: { owner: string; repo: string },
  now: () => Date,
): WatchRuntime {
  return {
    settingsReader: getDefaultCommitReader(project.owner, project.repo),
    getMailboxComments: getDefaultMailboxComments,
    now,
  };
}
