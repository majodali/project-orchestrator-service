/**
 * Sign-in for the web view (node P2-N021; the specification of P2-N003,
 * "Sign-in: the view token and the view cookie", decisions 4 and 13).
 *
 * The view token is held in Secrets Manager apart from the MCP bearer
 * token. It was a read-only credential until the rebuild's milestone
 * 4; since then the view also writes (a decision's answer, a node's
 * lifecycle action, and with them the merge of a node's pull
 * requests), so the token and the cookie it buys are write
 * credentials for the coordinating repository's plan. It is resolved
 * into the `VIEW_TOKEN` environment variable at deploy time. Sign-in exchanges it for the
 * view cookie. The cookie's value carries an expiry and an
 * HMAC-SHA256 signature, checked without a session store. The
 * signature key is derived from the view token by HMAC-SHA256 over a
 * fixed label, so rotating the token signs every device out (decision
 * 13). The cookie lives 30 days.
 */

import { createHmac } from "node:crypto";

import { safeEqual } from "../auth.js";

export const VIEW_COOKIE_NAME = "po_view";
export const VIEW_COOKIE_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;
/** The fixed label the cookie key is derived over (decision 13). */
export const VIEW_COOKIE_KEY_LABEL =
  "project-orchestrator-service view cookie key v1";
const COOKIE_VERSION = "v1";

export type ViewTokenConfig =
  { ok: true; viewToken: string } | { ok: false; reason: string };

/**
 * The view refuses to run when its token is unset, or equal to the MCP
 * bearer token: the two credentials must stay separate (V16). The MCP
 * endpoint does not read this, so it keeps answering.
 */
export function loadViewTokenConfig(
  env: NodeJS.ProcessEnv = process.env,
): ViewTokenConfig {
  const viewToken = env.VIEW_TOKEN;
  if (!viewToken) {
    return { ok: false, reason: "VIEW_TOKEN is not set" };
  }
  const mcpToken = env.MCP_AUTH_TOKEN;
  if (mcpToken && safeEqual(viewToken, mcpToken)) {
    return {
      ok: false,
      reason:
        "VIEW_TOKEN equals MCP_AUTH_TOKEN; the view token and the MCP bearer token must differ",
    };
  }
  return { ok: true, viewToken };
}

function cookieKey(viewToken: string): Buffer {
  return createHmac("sha256", viewToken).update(VIEW_COOKIE_KEY_LABEL).digest();
}

function signature(viewToken: string, expiresAt: number): string {
  return createHmac("sha256", cookieKey(viewToken))
    .update(`${COOKIE_VERSION}.${expiresAt}`)
    .digest("base64url");
}

/** The cookie value: version, expiry in Unix seconds, and signature. */
export function signViewCookie(viewToken: string, expiresAt: number): string {
  return `${COOKIE_VERSION}.${expiresAt}.${signature(viewToken, expiresAt)}`;
}

/**
 * True only for a value signed under the current view token whose
 * expiry has not passed and lies no further ahead than one cookie
 * lifetime.
 */
export function verifyViewCookie(
  viewToken: string,
  value: string | undefined,
  nowSeconds: number,
): boolean {
  if (!value) return false;
  const parts = value.split(".");
  if (parts.length !== 3) return false;
  const [version, expiresText, presented] = parts as [string, string, string];
  if (version !== COOKIE_VERSION || !/^[0-9]{1,12}$/.test(expiresText)) {
    return false;
  }
  const expiresAt = Number.parseInt(expiresText, 10);
  if (expiresAt <= nowSeconds) return false;
  if (expiresAt > nowSeconds + VIEW_COOKIE_MAX_AGE_SECONDS) return false;
  return safeEqual(presented, signature(viewToken, expiresAt));
}

/** The `Set-Cookie` value sign-in sends, with every attribute the
 * specification lists. */
export function viewCookieHeader(
  viewToken: string,
  nowSeconds: number,
): string {
  const expiresAt = nowSeconds + VIEW_COOKIE_MAX_AGE_SECONDS;
  return [
    `${VIEW_COOKIE_NAME}=${signViewCookie(viewToken, expiresAt)}`,
    "HttpOnly",
    "Secure",
    "SameSite=Strict",
    "Path=/view",
    `Max-Age=${VIEW_COOKIE_MAX_AGE_SECONDS}`,
  ].join("; ");
}

/** Constant-time check of a submitted token against the view token. */
export function viewTokenMatches(
  viewToken: string,
  submitted: string,
): boolean {
  return safeEqual(submitted, viewToken);
}

/** The fixed label the showcase link's key is derived over, distinct
 * from the view cookie's own (P5-N056): a showcase entry's HTML is
 * served sandboxed (criterion 3), so its own requests, and a sibling
 * file's it loads by a relative link (criterion 4), carry no cookie —
 * the browser treats a sandboxed document's origin as opaque, and an
 * opaque origin's requests as cross-site, which `SameSite=Strict`
 * excludes. The link the node panel renders carries this signed,
 * short-lived token instead, placed ahead of the repository path in
 * the URL so an unmodified relative reference still carries it (the
 * part of the path a relative reference replaces is only the last
 * segment). */
export const SHOWCASE_LINK_KEY_LABEL =
  "project-orchestrator-service showcase link key v1";
/** How long a showcase link is good for, once rendered into the node
 * panel (P5-N056): long enough to read a report, short enough that a
 * leaked link (a log, a browser history) stops working soon. */
export const SHOWCASE_LINK_MAX_AGE_SECONDS = 2 * 60 * 60;

function showcaseLinkKey(viewToken: string): Buffer {
  return createHmac("sha256", viewToken)
    .update(SHOWCASE_LINK_KEY_LABEL)
    .digest();
}

function showcaseLinkSignature(
  viewToken: string,
  owner: string,
  repo: string,
  taskId: string,
  expiresAt: number,
): string {
  return createHmac("sha256", showcaseLinkKey(viewToken))
    .update(`${COOKIE_VERSION}.${owner}/${repo}.${taskId}.${expiresAt}`)
    .digest("base64url");
}

/** A showcase link's token: expiry and signature, scoped to one task
 * in one repository — not to any one entry or path, so a relative
 * reference between two showcase files of the same task still
 * resolves under it (criterion 4). */
export function signShowcaseToken(
  viewToken: string,
  owner: string,
  repo: string,
  taskId: string,
  nowSeconds: number,
): string {
  const expiresAt = nowSeconds + SHOWCASE_LINK_MAX_AGE_SECONDS;
  return `${expiresAt}.${showcaseLinkSignature(viewToken, owner, repo, taskId, expiresAt)}`;
}

/** True only for a token signed under the current view token, for
 * this exact `owner/repo` and `taskId`, whose expiry has not passed
 * and lies no further ahead than one link's lifetime. */
export function verifyShowcaseToken(
  viewToken: string,
  token: string | undefined,
  owner: string,
  repo: string,
  taskId: string,
  nowSeconds: number,
): boolean {
  if (!token) return false;
  const parts = token.split(".");
  if (parts.length !== 2) return false;
  const [expiresText, presented] = parts as [string, string];
  if (!/^[0-9]{1,12}$/.test(expiresText)) return false;
  const expiresAt = Number.parseInt(expiresText, 10);
  if (expiresAt <= nowSeconds) return false;
  if (expiresAt > nowSeconds + SHOWCASE_LINK_MAX_AGE_SECONDS) return false;
  return safeEqual(
    presented,
    showcaseLinkSignature(viewToken, owner, repo, taskId, expiresAt),
  );
}
