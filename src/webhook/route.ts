/**
 * `POST /github/webhook` (node P2-N025, C5; the specification of
 * P2-N025, "C5 — GitHub's notifications"; criterion 18). Authenticated
 * not by the bearer token every other route uses, but by
 * `X-Hub-Signature-256` (src/webhook/verify.ts): an unsigned delivery
 * or one signed with the wrong secret is refused 401, with nothing
 * read or written (18a/b).
 *
 * Every other outcome answers 200 with `{ ok: true }`, `ignored`
 * naming why when nothing followed from it — GitHub does not retry a
 * 200, and none of these are errors: an event that is not `push`
 * (`ping`, sent when the webhook is created, included); a push to a
 * branch other than its repository's default; a repository this
 * deployment's project list does not serve; a push whose commits
 * touch no owned path (`src/webhook/push.ts`'s `touchedOwnedPaths`);
 * and a push the service made itself (`pushIsServiceMade`, checked
 * only once a push both is to the default branch and touches an
 * owned path — the cases before it need no marker read).
 *
 * The one case that writes: a push to the default branch, touching an
 * owned path, that the service did not make. The marker's `sha`
 * moves to the push's own head and `unexpected` names it (18d),
 * leaving `serviceSha` exactly as the marker already had it — this
 * route never makes a commit, so what the service itself last wrote
 * does not change. A deployment with no version marker configured
 * (src/marker/default.ts) still verifies the signature and answers
 * `ignored` the same way a push touching no owned path does: there is
 * nowhere to write the alert.
 */

import type { Hono } from "hono";

import { findProject, loadProjectList } from "../projects.js";
import type { Project } from "../projects.js";
import { getDefaultVersionMarker } from "../marker/default.js";
import type { VersionMarker } from "../marker/s3Marker.js";
import { logServiceError } from "../model/writeLog.js";
import { getWebhookSecret } from "./secret.js";
import { verifySignature } from "./verify.js";
import {
  isDefaultBranchPush,
  pushIsServiceMade,
  touchedOwnedPaths,
} from "./push.js";
import type { PushPayload } from "./push.js";

export interface WebhookOptions {
  /** Test-only: the deployment's project list, overriding
   * `MCP_PROJECTS`/`MCP_PROJECT`. */
  projects?: Project[];
  /** Test-only: the version marker, overriding the production S3
   * wiring. */
  marker?: VersionMarker;
  /** Test-only: the webhook secret, overriding Secrets Manager. */
  secret?: () => Promise<string>;
  now?: () => Date;
}

export function registerWebhookRoutes(
  app: Hono,
  options: WebhookOptions = {},
): void {
  const now = options.now ?? (() => new Date());

  app.post("/github/webhook", async (c) => {
    const rawBody = await c.req.raw.text();
    const signatureHeader = c.req.header("X-Hub-Signature-256");

    let secret: string;
    try {
      secret = options.secret
        ? await options.secret()
        : await getWebhookSecret();
    } catch (err) {
      // No project is known yet — the signature has not even been
      // checked, so there is nothing to name one from — and this
      // route makes no commit of its own to append a journal line
      // through: logged only (node P2-N266, criterion 1).
      logServiceError("webhook-secret-read", err);
      return c.json(
        {
          error: "server_misconfigured",
          reason: "the webhook secret could not be read",
        },
        500,
      );
    }

    if (!verifySignature(secret, rawBody, signatureHeader)) {
      return c.json(
        {
          error: "unauthorized",
          reason: "X-Hub-Signature-256 is missing or does not match",
        },
        401,
      );
    }

    const event = c.req.header("X-GitHub-Event");
    if (event !== "push") {
      return c.json({ ok: true, ignored: `event ${event ?? "(none)"}` });
    }

    let payload: PushPayload;
    try {
      payload = JSON.parse(rawBody) as PushPayload;
    } catch {
      return c.json(
        { error: "bad_request", reason: "the body is not valid JSON" },
        400,
      );
    }

    if (!isDefaultBranchPush(payload)) {
      return c.json({ ok: true, ignored: "not the default branch" });
    }

    const list = options.projects
      ? { ok: true as const, projects: options.projects }
      : loadProjectList(process.env);
    if (!list.ok) {
      return c.json({ ok: true, ignored: "no project list configured" });
    }
    const project = findProject(
      list.projects,
      payload.repository.owner.login,
      payload.repository.name,
    );
    if (!project) {
      return c.json({
        ok: true,
        ignored: `${payload.repository.owner.login}/${payload.repository.name} is not served`,
      });
    }

    const touched = touchedOwnedPaths(payload);
    if (touched.length === 0) {
      return c.json({ ok: true, ignored: "touches no owned path" });
    }

    const marker = options.marker ?? getDefaultVersionMarker();
    if (!marker) {
      return c.json({ ok: true, ignored: "no version marker configured" });
    }

    const existing = await marker.read(project.owner, project.repo);
    const lastServiceSha = existing?.serviceSha ?? null;
    if (pushIsServiceMade(payload, lastServiceSha)) {
      return c.json({ ok: true, ignored: "the service's own push" });
    }

    await marker.write(project.owner, project.repo, {
      sha: payload.after,
      writtenAt: now().toISOString(),
      serviceSha: lastServiceSha,
      unexpected: {
        sha: payload.after,
        at: now().toISOString(),
        paths: touched,
      },
    });

    return c.json({ ok: true, unexpected: true });
  });
}
