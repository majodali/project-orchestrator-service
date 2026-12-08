import { describe, expect, it } from "vitest";

import {
  openWaitsFromJournal,
  waitsForNode,
  type DeploymentWait,
} from "../src/view/deploymentWaits.js";

/**
 * The plan page's open deployment waits (P5-N096 child A), joined
 * against every `merge-watch` line ever opened — open or closed, a
 * wait routinely outliving the merge watch that would name its node
 * (specification, "The node a wait belongs to").
 */

const REPO = "majodali/project-orchestrator";
const SHA_1 = "1".repeat(40);

function waitOpenLine(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    event: "deployment-wait",
    ts: "2026-12-07T00:00:00Z",
    repository: REPO,
    runId: "1",
    workflow: "Ops apply",
    environment: "operations",
    sha: SHA_1,
    url: `https://github.com/${REPO}/actions/runs/1`,
    ...overrides,
  });
}

function waitCloseLine(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    event: "deployment-wait-cleared",
    ts: "2026-12-07T01:00:00Z",
    repository: REPO,
    runId: "1",
    status: "completed",
    conclusion: "success",
    ...overrides,
  });
}

function mergeWatchLine(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    event: "merge-watch",
    ts: "2026-12-06T23:50:00Z",
    repository: REPO,
    sha: SHA_1,
    pr: `${REPO}#9`,
    node: "P2-N223",
    task: "T900",
    session: null,
    ...overrides,
  });
}

describe("openWaitsFromJournal", () => {
  it("answers an open wait, matched to the node whose merge made its head commit", () => {
    const journal = [waitOpenLine(), mergeWatchLine()].join("\n");
    expect(openWaitsFromJournal(journal)).toEqual<DeploymentWait[]>([
      {
        repository: REPO,
        runId: "1",
        workflow: "Ops apply",
        environment: "operations",
        sha: SHA_1,
        url: `https://github.com/${REPO}/actions/runs/1`,
        since: "2026-12-07T00:00:00Z",
        node: "P2-N223",
      },
    ]);
  });

  it("names no node when no merge-watch line matches the wait's head commit", () => {
    const journal = waitOpenLine();
    expect(openWaitsFromJournal(journal)).toEqual([
      expect.objectContaining({ node: null }),
    ]);
  });

  it("matches a merge-watch line even once it has closed (the watch outlives at most an hour; the wait can outlive it)", () => {
    const journal = [
      waitOpenLine(),
      mergeWatchLine(),
      JSON.stringify({
        event: "merge-watch-passed",
        ts: "2026-12-07T00:30:00Z",
        repository: REPO,
        sha: SHA_1,
      }),
    ].join("\n");
    expect(openWaitsFromJournal(journal)[0]?.node).toBe("P2-N223");
  });

  it("leaves out a wait a closing line covers", () => {
    const journal = [waitOpenLine(), waitCloseLine()].join("\n");
    expect(openWaitsFromJournal(journal)).toEqual([]);
  });

  it("answers none from an empty journal", () => {
    expect(openWaitsFromJournal("")).toEqual([]);
  });
});

describe("waitsForNode", () => {
  it("keeps only the waits naming the given node", () => {
    const a: DeploymentWait = {
      repository: REPO,
      runId: "1",
      workflow: "Ops apply",
      environment: "operations",
      sha: SHA_1,
      url: "https://x",
      since: "2026-12-07T00:00:00Z",
      node: "P2-N223",
    };
    const b: DeploymentWait = { ...a, runId: "2", node: null };
    expect(waitsForNode([a, b], "P2-N223")).toEqual([a]);
  });
});
