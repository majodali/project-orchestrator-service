import { describe, expect, it } from "vitest";

import {
  failedWatchesForNode,
  openFailedWatches,
  type FailedWatch,
} from "../src/view/mergeWatchFailures.js";
import { decision } from "./support/states.js";

/**
 * The pure join behind the landing and node pages' open
 * `merge-watch-failed` reports (P2-N080, C2): the journal alone names
 * the repository, commit, node and pull request; the decision it
 * opened, read back from the state file already loaded, says whether
 * it still stands.
 */

const REPO = "majodali/project-orchestrator-service";
const SHA_1 = "1".repeat(40);

function openLine(
  opts: Partial<{
    repository: string;
    sha: string;
    pr: string;
    node: string;
  }> = {},
): string {
  return JSON.stringify({
    event: "merge-watch",
    ts: "2026-11-27T10:00:00Z",
    repository: opts.repository ?? REPO,
    sha: opts.sha ?? SHA_1,
    pr: opts.pr ?? `${REPO}#1`,
    node: opts.node ?? "P2-N001",
    task: null,
    session: null,
  });
}

function closeLine(
  opts: Partial<{
    repository: string;
    sha: string;
    decision: string | undefined;
    failing: { name: string; detailsUrl: string | null }[];
  }> = {},
): string {
  return JSON.stringify({
    event: "merge-watch-failed",
    ts: "2026-11-27T10:05:00Z",
    repository: opts.repository ?? REPO,
    sha: opts.sha ?? SHA_1,
    ...("decision" in opts
      ? { decision: opts.decision }
      : { decision: "D010" }),
    ...(opts.failing !== undefined ? { failing: opts.failing } : {}),
  });
}

describe("openFailedWatches", () => {
  it("joins a failed close to its opening line when the decision it named is still open", () => {
    const journal = [
      openLine(),
      closeLine({
        decision: "D010",
        failing: [{ name: "CI", detailsUrl: null }],
      }),
    ].join("\n");
    const decisions = [
      decision({
        id: "D010",
        node: "P2-N001",
        question: "Post-merge check failed: …",
      }),
    ];
    expect(openFailedWatches(journal, decisions)).toEqual<FailedWatch[]>([
      {
        repository: REPO,
        sha: SHA_1,
        node: "P2-N001",
        pr: `${REPO}#1`,
        decision: "D010",
        failing: [{ name: "CI", detailsUrl: null }],
      },
    ]);
  });

  it("leaves out a watch whose decision the owner already answered", () => {
    const journal = [openLine(), closeLine({ decision: "D010" })].join("\n");
    const decisions = [
      decision({
        id: "D010",
        node: "P2-N001",
        question: "x",
        chosen: "acknowledge",
        decided: "2026-11-28",
      }),
    ];
    expect(openFailedWatches(journal, decisions)).toEqual([]);
  });

  it("leaves out a close with no decision, or one whose decision is not found", () => {
    const noDecision = [openLine(), closeLine({ decision: undefined })].join(
      "\n",
    );
    expect(openFailedWatches(noDecision, [])).toEqual([]);

    const unknownDecision = [openLine(), closeLine({ decision: "D999" })].join(
      "\n",
    );
    expect(openFailedWatches(unknownDecision, [])).toEqual([]);
  });

  it("leaves out a close with no matching opening line", () => {
    const journal = closeLine({ decision: "D010" });
    const decisions = [
      decision({ id: "D010", node: "P2-N001", question: "x" }),
    ];
    expect(openFailedWatches(journal, decisions)).toEqual([]);
  });

  it("answers none from an empty journal", () => {
    expect(openFailedWatches("", [])).toEqual([]);
  });
});

describe("failedWatchesForNode", () => {
  it("keeps only the watches naming the given node", () => {
    const a: FailedWatch = {
      repository: REPO,
      sha: SHA_1,
      node: "P2-N001",
      pr: `${REPO}#1`,
      decision: "D010",
      failing: [],
    };
    const b: FailedWatch = { ...a, node: "P2-N002", decision: "D011" };
    expect(failedWatchesForNode([a, b], "P2-N001")).toEqual([a]);
  });
});
