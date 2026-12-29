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
 * owned path — the cases before it need no marker read). The one
 * exception is the project list itself: when no resolution reached
 * the request scope at all, or the resolved list is misconfigured
 * (RU-013), neither push nor `deployment_review` can be served
 * against anything, and both answer 500 `server_misconfigured`
 * (node P6-N087, specification §9) — the one case here worth a
 * retry, unlike a repository the list simply does not serve.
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
 *
 * The same route also takes `deployment_review` (P5-N096 child A;
 * D601 — the owner's chosen mechanism over the plan's page-load read
 * of GitHub's Actions API): a `requested` delivery for a repository
 * this deployment serves opens a `deployment-wait` journal line
 * (`src/fire/ledger.ts`) for the plan page's own section to show; an
 * `approved` or `rejected` delivery that ends the wait closes it with
 * `deployment-wait-cleared`. Unlike the push case above, this one
 * does write to the served project's own journal, through the same
 * `StateStore` a tool call writes through — `options.storeFn`, test-
 * only, overrides the default (`defaultStoreForProject`,
 * `src/stateTools.ts`). A read or write that fails changes nothing
 * and fails nothing (the plan's own rule for this read): logged, and
 * answered `ignored`, never a 500 that would have GitHub retry a
 * delivery whose outcome a later one will still reach.
 */

import type { Context, Hono } from "hono";

import { findProject } from "../projects.js";
import type { Project } from "../projects.js";
import { getRequestProjectList } from "../model/requestScope.js";
import { getDefaultVersionMarker } from "../marker/default.js";
import type { VersionMarker } from "../marker/s3Marker.js";
import { logServiceError } from "../model/writeLog.js";
import type { StateStore } from "../model/store.js";
import { defaultStoreForProject } from "../stateTools.js";
import {
  deploymentWaitClearedLine,
  deploymentWaitLine,
  parseJournal,
} from "../fire/ledger.js";
import { hasOpenDeploymentWait } from "../fire/deploymentWait.js";
import {
  isRequestedPayload,
  isResolvedPayload,
  parseDeploymentReviewPayload,
  requestedToWaitLine,
  resolvedToClearLine,
} from "./deploymentReview.js";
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
  /** Test-only: the store a `deployment_review` delivery writes
   * through, overriding `defaultStoreForProject`. */
  storeFn?: (project: Project) => StateStore;
  now?: () => Date;
}

/** The deployment's project list, in the shape `findProject` reads,
 * from the resolution the top-level middleware already put on the
 * request scope (node P6-N087, specification §9) — never
 * `loadProjectList` itself any more, matching every other reader.
 * `undefined` (no resolution reached the scope at all) refuses the
 * same way a misconfigured list does, each case's own message built
 * exactly as `httpApp.ts`'s and `view/routes.ts`'s own readers build
 * it, naming the route only in the "not resolved" case: there is
 * nothing to serve this delivery against, so unlike the `ignored`
 * 200s this route otherwise answers, this is the one case worth a
 * retry, answered 500 at each call site below. */
function resolvedProjectsOrMisconfigured(
  scope: ReturnType<typeof getRequestProjectList>,
  routePath: string,
):
  | { ok: true; projects: Project[] }
  | { ok: false; status: 500; message: string } {
  if (!scope) {
    return {
      ok: false,
      status: 500,
      message: `the deployment's project list was not resolved for this request (route ${routePath})`,
    };
  }
  if (!scope.ok) {
    return {
      ok: false,
      status: 500,
      message: `the deployment's project list is misconfigured: ${scope.missing.join("; ")}`,
    };
  }
  return { ok: true, projects: [...scope.list.projects] };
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
    if (event === "deployment_review") {
      return handleDeploymentReview(c, rawBody, options, now);
    }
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
      : resolvedProjectsOrMisconfigured(
          getRequestProjectList(),
          c.req.routePath,
        );
    if (!list.ok) {
      return c.json(
        { error: "server_misconfigured", reason: list.message },
        list.status,
      );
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

/**
 * `deployment_review` (P5-N096 child A; D601): opens or closes a
 * `deployment-wait` journal line for the project the delivery names.
 * Split out of the route handler above only because its action
 * narrows `parsed`'s type; it shares that handler's signature read
 * and project resolution rather than this function's own.
 */
async function handleDeploymentReview(
  c: Context,
  rawBody: string,
  options: WebhookOptions,
  now: () => Date,
): Promise<Response> {
  let payload: unknown;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return c.json(
      { error: "bad_request", reason: "the body is not valid JSON" },
      400,
    );
  }
  const parsed = parseDeploymentReviewPayload(payload);
  if (parsed === null) {
    return c.json({
      ok: true,
      ignored: "unreadable deployment_review payload",
    });
  }

  const list = options.projects
    ? { ok: true as const, projects: options.projects }
    : resolvedProjectsOrMisconfigured(getRequestProjectList(), c.req.routePath);
  if (!list.ok) {
    return c.json(
      { error: "server_misconfigured", reason: list.message },
      list.status,
    );
  }
  const project = findProject(
    list.projects,
    parsed.repository.owner.login,
    parsed.repository.name,
  );
  if (!project) {
    return c.json({
      ok: true,
      ignored: `${parsed.repository.owner.login}/${parsed.repository.name} is not served`,
    });
  }

  const store = options.storeFn
    ? options.storeFn(project)
    : defaultStoreForProject(project, now);

  try {
    if (isRequestedPayload(parsed)) {
      const line = requestedToWaitLine(parsed, now());
      if (line === null) {
        return c.json({ ok: true, ignored: "no required reviewer named" });
      }
      const { sha } = await store.read();
      const journalText = await store.readJournalAt(sha);
      const { deploymentWaitOpens, deploymentWaitCloses } =
        parseJournal(journalText);
      if (
        hasOpenDeploymentWait(
          deploymentWaitOpens,
          deploymentWaitCloses,
          line.repository,
          line.runId,
        )
      ) {
        return c.json({
          ok: true,
          ignored: "already an open wait for this run",
        });
      }
      await store.appendJournalLine(
        `deployment wait opened: ${line.repository}#${line.runId}`,
        () => deploymentWaitLine(line),
      );
      return c.json({ ok: true, deploymentWait: "opened" });
    }

    if (isResolvedPayload(parsed)) {
      const line = resolvedToClearLine(parsed, now());
      if (line === null) {
        return c.json({
          ok: true,
          ignored:
            parsed.action === "approved"
              ? "still waiting on another required reviewer"
              : "no workflow run named",
        });
      }
      await store.appendJournalLine(
        `deployment wait cleared: ${line.repository}#${line.runId}`,
        () => deploymentWaitClearedLine(line),
      );
      return c.json({ ok: true, deploymentWait: "cleared" });
    }

    return c.json({
      ok: true,
      ignored: `deployment_review action ${parsed.action}`,
    });
  } catch (err) {
    console.error(
      "deployment_review handling failed:",
      err instanceof Error ? err.message : String(err),
    );
    return c.json({
      ok: true,
      ignored: "the journal could not be read or written",
    });
  }
}
