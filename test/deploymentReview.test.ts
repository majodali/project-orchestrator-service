import { describe, expect, it } from "vitest";

import {
  isRequestedPayload,
  isResolvedPayload,
  parseDeploymentReviewPayload,
  requestedToWaitLine,
  resolvedToClearLine,
  type DeploymentReviewPayload,
  type DeploymentReviewRequestedPayload,
  type DeploymentReviewResolvedPayload,
} from "../src/webhook/deploymentReview.js";

function asRequested(
  payload: DeploymentReviewPayload | null,
): DeploymentReviewRequestedPayload {
  if (payload === null || !isRequestedPayload(payload)) {
    throw new Error("expected a requested payload");
  }
  return payload;
}

function asResolved(
  payload: DeploymentReviewPayload | null,
): DeploymentReviewResolvedPayload {
  if (payload === null || !isResolvedPayload(payload)) {
    throw new Error("expected a resolved payload");
  }
  return payload;
}

/**
 * Reading a `deployment_review` webhook payload (P5-N096 child A;
 * D601 — the owner's chosen mechanism over the plan's page-load
 * read). Fixtures follow the shape `octokit/webhooks`' own payload
 * examples give for this event.
 */

const OWNER = "majodali";
const REPO = "project-orchestrator";
const NOW = new Date("2026-12-07T10:00:00.000Z");

function workflowRun(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: 47714296230,
    name: "Ops apply",
    head_sha: "a".repeat(40),
    html_url: `https://github.com/${OWNER}/${REPO}/actions/runs/47714296230`,
    status: "waiting",
    conclusion: null,
    ...overrides,
  };
}

function requestedBody(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    action: "requested",
    environment: "operations",
    reviewers: [{ type: "User", reviewer: { login: "majodali" } }],
    workflow_run: workflowRun(),
    repository: { name: REPO, owner: { login: OWNER } },
    ...overrides,
  };
}

function resolvedBody(
  action: "approved" | "rejected",
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    action,
    workflow_run: workflowRun(),
    repository: { name: REPO, owner: { login: OWNER } },
    ...overrides,
  };
}

describe("parseDeploymentReviewPayload", () => {
  it("reads a requested delivery", () => {
    const parsed = parseDeploymentReviewPayload(requestedBody());
    expect(parsed).toEqual({
      action: "requested",
      environment: "operations",
      reviewers: [{ type: "User", reviewer: { login: "majodali" } }],
      workflow_run: {
        id: 47714296230,
        name: "Ops apply",
        head_sha: "a".repeat(40),
        html_url: `https://github.com/${OWNER}/${REPO}/actions/runs/47714296230`,
        status: "waiting",
        conclusion: null,
      },
      repository: { name: REPO, owner: { login: OWNER } },
    });
  });

  it("reads an approved delivery, with no environment field", () => {
    const parsed = parseDeploymentReviewPayload(resolvedBody("approved"));
    expect(parsed?.action).toBe("approved");
  });

  it("reads a rejected delivery", () => {
    const parsed = parseDeploymentReviewPayload(resolvedBody("rejected"));
    expect(parsed?.action).toBe("rejected");
  });

  it("reads an action this service does not act on, by its repository alone", () => {
    const parsed = parseDeploymentReviewPayload({
      action: "something-else",
      repository: { name: REPO, owner: { login: OWNER } },
    });
    expect(parsed).toEqual({
      action: "something-else",
      repository: { name: REPO, owner: { login: OWNER } },
    });
  });

  it("answers a null workflow_run as null, not a throw", () => {
    const parsed = parseDeploymentReviewPayload(
      requestedBody({ workflow_run: null }),
    );
    expect(parsed).toMatchObject({ workflow_run: null });
  });

  it("answers null for a payload with no readable repository", () => {
    expect(parseDeploymentReviewPayload({ action: "requested" })).toBeNull();
    expect(parseDeploymentReviewPayload(null)).toBeNull();
    expect(parseDeploymentReviewPayload("not an object")).toBeNull();
  });

  it("answers null for a requested delivery with no environment", () => {
    expect(
      parseDeploymentReviewPayload({
        action: "requested",
        repository: { name: REPO, owner: { login: OWNER } },
      }),
    ).toBeNull();
  });
});

describe("isRequestedPayload / isResolvedPayload", () => {
  it("narrow by action, never confusing the two", () => {
    const requested = parseDeploymentReviewPayload(
      requestedBody(),
    ) as DeploymentReviewPayload;
    const approved = parseDeploymentReviewPayload(
      resolvedBody("approved"),
    ) as DeploymentReviewPayload;
    expect(isRequestedPayload(requested)).toBe(true);
    expect(isResolvedPayload(requested)).toBe(false);
    expect(isRequestedPayload(approved)).toBe(false);
    expect(isResolvedPayload(approved)).toBe(true);
  });
});

describe("requestedToWaitLine", () => {
  it("builds a deployment-wait candidate from a requested delivery", () => {
    const parsed = parseDeploymentReviewPayload(requestedBody());
    const line = requestedToWaitLine(asRequested(parsed), NOW);
    expect(line).toEqual({
      ts: "2026-12-07T10:00:00Z",
      repository: `${OWNER}/${REPO}`,
      runId: "47714296230",
      workflow: "Ops apply",
      environment: "operations",
      sha: "a".repeat(40),
      url: `https://github.com/${OWNER}/${REPO}/actions/runs/47714296230`,
    });
  });

  it("answers null when no reviewer is named (never seen from GitHub in practice)", () => {
    const parsed = parseDeploymentReviewPayload(
      requestedBody({ reviewers: [] }),
    );
    expect(requestedToWaitLine(asRequested(parsed), NOW)).toBeNull();
  });

  it("answers null when the delivery names no workflow run", () => {
    const parsed = parseDeploymentReviewPayload(
      requestedBody({ workflow_run: null }),
    );
    expect(requestedToWaitLine(asRequested(parsed), NOW)).toBeNull();
  });
});

describe("resolvedToClearLine", () => {
  it("builds a clearing line straight from the delivery's own run status, for a single-reviewer approval", () => {
    const parsed = parseDeploymentReviewPayload(
      resolvedBody("approved", {
        workflow_run: workflowRun({ status: "queued", conclusion: null }),
      }),
    );
    const line = resolvedToClearLine(asResolved(parsed), NOW);
    expect(line).toEqual({
      ts: "2026-12-07T10:00:00Z",
      repository: `${OWNER}/${REPO}`,
      runId: "47714296230",
      status: "queued",
      conclusion: null,
    });
  });

  it("answers null for an approved delivery whose run is still waiting on another required reviewer", () => {
    const parsed = parseDeploymentReviewPayload(
      resolvedBody("approved", {
        workflow_run: workflowRun({ status: "waiting" }),
      }),
    );
    expect(resolvedToClearLine(asResolved(parsed), NOW)).toBeNull();
  });

  it("always clears a rejected delivery, even while the run still reads waiting", () => {
    const parsed = parseDeploymentReviewPayload(
      resolvedBody("rejected", {
        workflow_run: workflowRun({ status: "waiting", conclusion: null }),
      }),
    );
    expect(resolvedToClearLine(asResolved(parsed), NOW)).toEqual({
      ts: "2026-12-07T10:00:00Z",
      repository: `${OWNER}/${REPO}`,
      runId: "47714296230",
      status: "waiting",
      conclusion: null,
    });
  });

  it("answers null when the delivery names no workflow run", () => {
    const parsed = parseDeploymentReviewPayload(
      resolvedBody("approved", { workflow_run: null }),
    );
    expect(resolvedToClearLine(asResolved(parsed), NOW)).toBeNull();
  });
});
