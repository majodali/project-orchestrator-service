import { describe, expect, it } from "vitest";

import {
  hasOpenDeploymentWait,
  openDeploymentWaits,
} from "../src/fire/deploymentWait.js";
import type {
  DeploymentWaitClearedLine,
  DeploymentWaitLine,
} from "../src/fire/ledger.js";

/**
 * The pure derivation behind the deployment wait (P5-N096 child A;
 * D601): which `deployment-wait` lines the journal still counts as
 * open, deduplicated the way `openMergeWatches` dedupes
 * (specification, child A criterion 10).
 */

const REPO = "majodali/project-orchestrator";

function open(opts: Partial<DeploymentWaitLine> = {}): DeploymentWaitLine {
  return {
    ts: "2026-12-07T00:00:00Z",
    repository: opts.repository ?? REPO,
    runId: opts.runId ?? "1",
    workflow: opts.workflow ?? "Ops apply",
    environment: opts.environment ?? "operations",
    sha: opts.sha ?? "1".repeat(40),
    url: opts.url ?? `https://github.com/${REPO}/actions/runs/1`,
  };
}

function close(
  opts: Partial<DeploymentWaitClearedLine> = {},
): DeploymentWaitClearedLine {
  return {
    ts: "2026-12-07T01:00:00Z",
    repository: opts.repository ?? REPO,
    runId: opts.runId ?? "1",
    status: opts.status ?? null,
    conclusion: opts.conclusion ?? null,
  };
}

describe("openDeploymentWaits", () => {
  it("answers an open line with no closing line", () => {
    expect(openDeploymentWaits([open()], [])).toEqual([open()]);
  });

  it("leaves out a wait a closing line of the same repository and run id covers", () => {
    expect(openDeploymentWaits([open()], [close()])).toEqual([]);
  });

  it("keeps a wait whose close names a different run", () => {
    expect(openDeploymentWaits([open()], [close({ runId: "2" })])).toEqual([
      open(),
    ]);
  });

  it("keeps a wait whose close names a different repository", () => {
    expect(
      openDeploymentWaits([open()], [close({ repository: "other/repo" })]),
    ).toEqual([open()]);
  });

  it("shows a line written twice, by a redelivered webhook, once", () => {
    expect(openDeploymentWaits([open(), open()], [])).toEqual([open()]);
  });

  it("answers none from an empty journal", () => {
    expect(openDeploymentWaits([], [])).toEqual([]);
  });
});

describe("hasOpenDeploymentWait", () => {
  it("is true for a run with an open wait", () => {
    expect(hasOpenDeploymentWait([open()], [], REPO, "1")).toBe(true);
  });

  it("is false once a closing line covers it", () => {
    expect(hasOpenDeploymentWait([open()], [close()], REPO, "1")).toBe(false);
  });

  it("is false for a run never opened", () => {
    expect(hasOpenDeploymentWait([], [], REPO, "1")).toBe(false);
  });
});
