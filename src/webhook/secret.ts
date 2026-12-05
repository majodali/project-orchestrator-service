/**
 * The webhook route's own shared secret (node P2-N025, C5; the
 * specification of P2-N025, "C5 — GitHub's notifications"): a Secrets
 * Manager secret named under `agent/project-orchestrator`, so the
 * function's existing `ReadFireTokens` grant (template.yaml) already
 * covers it — no template change. Read at runtime, the same mechanism
 * `src/fire/secrets.ts` already uses for the fire and triager tokens,
 * reused here rather than duplicated: this is a second caller of a
 * secret reader that was never specific to firing, only named for it.
 * Its value is owner action O-N025-3, never a literal here or in git.
 */

import { getFireToken } from "../fire/secrets.js";

export const WEBHOOK_SECRET_NAME = "agent/project-orchestrator/github-webhook";

export function getWebhookSecret(options?: {
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  fetchImpl?: typeof fetch;
}): Promise<string> {
  return getFireToken(WEBHOOK_SECRET_NAME, options);
}
