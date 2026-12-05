/**
 * Reading a GitHub `push` webhook payload (node P2-N025, C5; the
 * specification of P2-N025, "C5 — GitHub's notifications"): which
 * repository and branch it names, which of the five owned paths it
 * touched, and whether the service made it itself.
 */

import { isWritablePath } from "../model/store.js";

export interface PushCommit {
  added?: string[];
  removed?: string[];
  modified?: string[];
}

export interface PushPayload {
  ref: string;
  after: string;
  repository: {
    name: string;
    owner: { login: string };
    default_branch: string;
  };
  sender?: { type?: string };
  commits?: PushCommit[];
}

/** Whether `payload` is a push to its repository's own default
 * branch, never a tag push or a push to another branch. */
export function isDefaultBranchPush(payload: PushPayload): boolean {
  return payload.ref === `refs/heads/${payload.repository.default_branch}`;
}

/** Every owned path (`src/model/store.ts`'s `isWritablePath`) any
 * commit in the push added, removed or modified, each named once. */
export function touchedOwnedPaths(payload: PushPayload): string[] {
  const paths = new Set<string>();
  for (const commit of payload.commits ?? []) {
    const named = [
      ...(commit.added ?? []),
      ...(commit.removed ?? []),
      ...(commit.modified ?? []),
    ];
    for (const path of named) {
      if (isWritablePath(path)) paths.add(path);
    }
  }
  return [...paths];
}

/** Whether the service made this push itself, by either of the two
 * signals the specification names: the sender is the installed App's
 * bot (`src/planRegister/gitWriter.ts`'s `commitFiles` sets no
 * `author` or `committer`, so GitHub attributes the commit to the
 * App), or the pushed head is the last SHA the marker recorded the
 * service writing. Each alone is sufficient (criterion 18e: "proven
 * by a test over both payloads"). */
export function pushIsServiceMade(
  payload: PushPayload,
  lastServiceSha: string | null,
): boolean {
  if (payload.sender?.type === "Bot") return true;
  return lastServiceSha !== null && payload.after === lastServiceSha;
}
