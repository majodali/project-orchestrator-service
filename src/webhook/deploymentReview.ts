/**
 * Reading a GitHub `deployment_review` webhook payload (P5-N096 child
 * A; D601 — the owner's chosen mechanism, over the plan's page-load
 * read of `actions/runs?status=waiting`). GitHub sends this event
 * only when a workflow run is actually held at an environment with a
 * required reviewer (never for a wait timer or a branch policy, the
 * ambiguity the plan's F3 named for the page-load read), and its
 * `approved`/`rejected` deliveries already carry the run's own
 * `status` and `conclusion` at that moment, so neither delivery needs
 * a confirming GitHub call of its own.
 *
 * Three actions: `requested` (the run now waits on the named
 * `reviewers`), `approved` and `rejected` (one reviewer's decision —
 * with more than one required reviewer, `approved` can arrive before
 * the run actually leaves `waiting`; `requestedToWaitLine`/
 * `resolvedToClearLine` below are pure, so this file reads GitHub's
 * own data, never GitHub).
 */

export interface DeploymentReviewRepository {
  readonly name: string;
  readonly owner: { readonly login: string };
}

export interface DeploymentReviewWorkflowRun {
  readonly id: number;
  readonly name: string;
  readonly head_sha: string;
  readonly html_url: string;
  readonly status: string | null;
  readonly conclusion: string | null;
}

export interface DeploymentReviewRequestedPayload {
  readonly action: "requested";
  readonly environment: string;
  readonly reviewers: readonly unknown[];
  readonly workflow_run: DeploymentReviewWorkflowRun | null;
  readonly repository: DeploymentReviewRepository;
}

export interface DeploymentReviewResolvedPayload {
  readonly action: "approved" | "rejected";
  readonly workflow_run: DeploymentReviewWorkflowRun | null;
  readonly repository: DeploymentReviewRepository;
}

export interface DeploymentReviewOtherPayload {
  readonly action: string;
  readonly repository: DeploymentReviewRepository;
}

export type DeploymentReviewPayload =
  | DeploymentReviewRequestedPayload
  | DeploymentReviewResolvedPayload
  | DeploymentReviewOtherPayload;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isString(value: unknown): value is string {
  return typeof value === "string";
}

function parseRepository(value: unknown): DeploymentReviewRepository | null {
  if (!isRecord(value) || !isString(value.name)) return null;
  const owner = value.owner;
  if (!isRecord(owner) || !isString(owner.login)) return null;
  return { name: value.name, owner: { login: owner.login } };
}

function parseWorkflowRun(value: unknown): DeploymentReviewWorkflowRun | null {
  if (!isRecord(value)) return null;
  if (
    typeof value.id !== "number" ||
    !isString(value.head_sha) ||
    !isString(value.html_url)
  ) {
    return null;
  }
  return {
    id: value.id,
    name: isString(value.name) ? value.name : "",
    head_sha: value.head_sha,
    html_url: value.html_url,
    status: isString(value.status) ? value.status : null,
    conclusion: isString(value.conclusion) ? value.conclusion : null,
  };
}

/** `raw`, parsed from the webhook's JSON body, as a `deployment_review`
 * payload; null when it names no readable `repository` at all — every
 * delivery, whatever its `action`, carries one. */
export function parseDeploymentReviewPayload(
  raw: unknown,
): DeploymentReviewPayload | null {
  if (!isRecord(raw)) return null;
  const repository = parseRepository(raw.repository);
  if (repository === null) return null;
  const action = raw.action;
  if (action === "requested") {
    const environment = raw.environment;
    if (!isString(environment)) return null;
    return {
      action: "requested",
      environment,
      reviewers: Array.isArray(raw.reviewers) ? raw.reviewers : [],
      workflow_run: parseWorkflowRun(raw.workflow_run),
      repository,
    };
  }
  if (action === "approved" || action === "rejected") {
    return {
      action,
      workflow_run: parseWorkflowRun(raw.workflow_run),
      repository,
    };
  }
  return { action: isString(action) ? action : "(unknown)", repository };
}

/** Narrows a parsed payload to its `requested` shape: a plain `===`
 * check on `action` would not narrow `DeploymentReviewOtherPayload`
 * away, since its own `action` is typed as the general `string`. */
export function isRequestedPayload(
  payload: DeploymentReviewPayload,
): payload is DeploymentReviewRequestedPayload {
  return payload.action === "requested";
}

/** Narrows a parsed payload to its `approved`/`rejected` shape, the
 * same way `isRequestedPayload` does. */
export function isResolvedPayload(
  payload: DeploymentReviewPayload,
): payload is DeploymentReviewResolvedPayload {
  return payload.action === "approved" || payload.action === "rejected";
}

function repositoryId(repo: DeploymentReviewRepository): string {
  return `${repo.owner.login}/${repo.name}`;
}

function isoNoMillis(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** The `deployment-wait` line a `requested` delivery opens, or null
 * when it names no required reviewer (child A criterion 5 — never
 * seen in practice, since GitHub sends this action only for a run
 * genuinely held on a reviewer, but checked anyway rather than
 * trusted blindly) or no workflow run (nothing to link to). */
export function requestedToWaitLine(
  payload: DeploymentReviewRequestedPayload,
  now: Date,
): {
  ts: string;
  repository: string;
  runId: string;
  workflow: string;
  environment: string;
  sha: string;
  url: string;
} | null {
  if (payload.reviewers.length === 0) return null;
  const run = payload.workflow_run;
  if (run === null) return null;
  return {
    ts: isoNoMillis(now),
    repository: repositoryId(payload.repository),
    runId: String(run.id),
    workflow: run.name,
    environment: payload.environment,
    sha: run.head_sha,
    url: run.html_url,
  };
}

/** The `deployment-wait-cleared` line an `approved` or `rejected`
 * delivery writes, or null when there is nothing to clear: no
 * workflow run named, or an `approved` whose run is still `waiting`
 * on another required reviewer. A `rejected` always clears — GitHub
 * cancels the whole review on any one required reviewer's
 * rejection. */
export function resolvedToClearLine(
  payload: DeploymentReviewResolvedPayload,
  now: Date,
): {
  ts: string;
  repository: string;
  runId: string;
  status: string | null;
  conclusion: string | null;
} | null {
  const run = payload.workflow_run;
  if (run === null) return null;
  if (payload.action === "approved" && run.status === "waiting") return null;
  return {
    ts: isoNoMillis(now),
    repository: repositoryId(payload.repository),
    runId: String(run.id),
    status: run.status,
    conclusion: run.conclusion,
  };
}
