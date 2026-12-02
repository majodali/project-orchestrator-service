/**
 * Production wiring for `MailboxComments` (P5-N043, criterion 1): the
 * same App-token pattern as src/planRegister/defaultFetcher.ts, kept
 * in its own small cache here rather than sharing that module's
 * private one, since a mailbox lives in whichever repository the
 * caller names, not necessarily this deployment's configured project.
 */

import { loadGithubAppConfig } from "../githubAppConfig.js";
import { GithubAppNotConfiguredError } from "../planRegister/defaultFetcher.js";
import { createRepoInstallationTokenProvider } from "../planRegister/githubAppAuth.js";
import type { InstallationTokenProvider } from "../planRegister/githubAppAuth.js";
import { GithubAppMailboxComments } from "./mailboxComment.js";
import type { MailboxComments } from "./mailboxComment.js";

export { GithubAppNotConfiguredError };

function repoKey(owner: string, repo: string): string {
  return `${owner}/${repo}`;
}

const tokenProviders = new Map<string, InstallationTokenProvider>();
const clients = new Map<string, GithubAppMailboxComments>();

/** The mailbox comment client for one repository: its own App token,
 * resolving which installation backs it lazily, on first use. */
export function getDefaultMailboxComments(
  owner: string,
  repo: string,
  env: NodeJS.ProcessEnv = process.env,
): MailboxComments {
  const key = repoKey(owner, repo);
  const cached = clients.get(key);
  if (cached) return cached;

  const result = loadGithubAppConfig(env);
  if (!result.ok) throw new GithubAppNotConfiguredError(result.missing);

  let tokenProvider = tokenProviders.get(key);
  if (!tokenProvider) {
    tokenProvider = createRepoInstallationTokenProvider(
      result.config,
      owner,
      repo,
    );
    tokenProviders.set(key, tokenProvider);
  }

  const client = new GithubAppMailboxComments(tokenProvider);
  clients.set(key, client);
  return client;
}
