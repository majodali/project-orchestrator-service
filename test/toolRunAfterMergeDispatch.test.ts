import { describe, expect, it } from "vitest";

import { dispatchAfterMergeTools } from "../src/toolRun/afterMergeDispatch.js";
import {
  findToolRun,
  parseToolRunJournal,
  toolRunIdentifier,
} from "../src/toolRun/ledger.js";
import { FakeToolRun } from "./support/view.js";

/**
 * Dispatching the merged node's `afterMerge` tools at a merge
 * (P6-N007, child A4, docs/specs/p6-n007-tool-points-in-the-service.md,
 * Criteria of child A4, criteria 1 to 3 and 8): `dispatchAfterMergeTools`
 * against a fake tool-run client and an in-memory journal — never a
 * real GitHub call.
 */

const NODE = {
  id: "P6-N059",
  title: "The tool point after the merge",
  stage: "done",
};
const NOW = new Date("2026-12-08T01:00:00Z");

function harness() {
  const lines: string[] = [];
  const toolRun = new FakeToolRun();
  const deps = {
    getToolRun: () => toolRun,
    defaultBranch: async () => "main",
    readJournal: async () => lines.join("\n"),
    appendJournalLine: async (_message: string, buildLine: () => string) => {
      lines.push(buildLine());
    },
    now: () => NOW,
  };
  return { lines, toolRun, deps };
}

const ATTRIBUTES = {
  project: "majodali/project-orchestrator",
  repository: "majodali/project-orchestrator-service",
  fence: null,
  acceptanceCheck: null,
};

describe("dispatchAfterMergeTools", () => {
  it("makes no GitHub call at all when the effective list is empty", async () => {
    const { toolRun, deps } = harness();
    await dispatchAfterMergeTools(
      deps,
      [{ ref: "majodali/x#1", sha: "a".repeat(40) }],
      NODE,
      [],
      "T1",
      ATTRIBUTES,
    );
    expect(toolRun.dispatches).toHaveLength(0);
  });

  it("dispatches one tool-run per merge commit and workflow", async () => {
    const { lines, toolRun, deps } = harness();
    const commits = [
      { ref: "majodali/project-orchestrator-service#1", sha: "a".repeat(40) },
      { ref: "majodali/project-orchestrator-service#2", sha: "b".repeat(40) },
    ];
    await dispatchAfterMergeTools(
      deps,
      commits,
      NODE,
      ["ci.yml", "lint.yml"],
      "T1",
      ATTRIBUTES,
    );
    expect(toolRun.dispatches).toHaveLength(4);
    const journal = parseToolRunJournal(lines.join("\n"));
    expect(journal.opens).toHaveLength(4);
    for (const mc of commits) {
      for (const workflow of ["ci.yml", "lint.yml"]) {
        const identifier = toolRunIdentifier(
          NODE.id,
          "afterMerge",
          workflow,
          mc.sha,
        );
        const { open } = findToolRun(journal, identifier);
        expect(open).not.toBeNull();
        expect(open!.subjectCommit).toBe(mc.sha);
        expect(open!.dispatchedRef).toBe("main");
      }
    }
  });

  it("records a dispatch failure as closed none, with no open line", async () => {
    const { lines, toolRun, deps } = harness();
    toolRun.failDispatch("workflow not found");
    const sha = "a".repeat(40);
    await dispatchAfterMergeTools(
      deps,
      [{ ref: "majodali/project-orchestrator-service#1", sha }],
      NODE,
      ["ci.yml"],
      "T1",
      ATTRIBUTES,
    );
    const identifier = toolRunIdentifier(NODE.id, "afterMerge", "ci.yml", sha);
    const journal = parseToolRunJournal(lines.join("\n"));
    const { open, close } = findToolRun(journal, identifier);
    expect(open).toBeNull();
    expect(close).not.toBeNull();
    expect(close!.verdict).toBe("none");
    expect(close!.runUrl).toBeUndefined();
    expect(close!.conclusion).toBeUndefined();
  });

  it("leaves a run open, with no close, when the dispatch succeeded but the immediate read failed", async () => {
    const { lines, toolRun, deps } = harness();
    toolRun.failRead("transient 500");
    const sha = "a".repeat(40);
    await dispatchAfterMergeTools(
      deps,
      [{ ref: "majodali/project-orchestrator-service#1", sha }],
      NODE,
      ["ci.yml"],
      "T1",
      ATTRIBUTES,
    );
    const identifier = toolRunIdentifier(NODE.id, "afterMerge", "ci.yml", sha);
    const journal = parseToolRunJournal(lines.join("\n"));
    const { open, close } = findToolRun(journal, identifier);
    // The dispatch itself succeeded (one open line was written); only
    // the read that followed it failed, so nothing closes it as
    // "none" — a later, lazy read tries again.
    expect(open).not.toBeNull();
    expect(close).toBeNull();
  });

  it("resolves the repository from the node's own repository, never a merge commit's ref (criterion 2)", async () => {
    const { toolRun, deps } = harness();
    const calls: string[] = [];
    const branches: string[] = [];
    const dispatchingDeps = {
      ...deps,
      getToolRun: (owner: string, repo: string) => {
        calls.push(`${owner}/${repo}`);
        return toolRun;
      },
      defaultBranch: async (repository: string) => {
        branches.push(repository);
        return "main";
      },
    };
    // The merge commit's own ref names a different repository than the
    // node's: a dependency's pull request, merged by this node's own
    // write. The dispatch still goes to the node's repository, so the
    // lazy read — which also resolves `repositoryOf(node, state)` —
    // finds the run it is looking for (`src/fire/run.ts`).
    await dispatchAfterMergeTools(
      dispatchingDeps,
      [{ ref: "someoneelse/other-repo#9", sha: "a".repeat(40) }],
      NODE,
      ["ci.yml"],
      "T1",
      ATTRIBUTES,
    );
    expect(calls).toEqual(["majodali/project-orchestrator-service"]);
    expect(branches).toEqual(["majodali/project-orchestrator-service"]);
  });

  it("records every merge commit unstarted when the node repository's default branch cannot be read", async () => {
    const { lines, deps } = harness();
    const failingDeps = {
      ...deps,
      defaultBranch: async () => {
        throw new Error("503 from GitHub");
      },
    };
    const commits = [
      { ref: "majodali/project-orchestrator-service#1", sha: "a".repeat(40) },
      { ref: "majodali/project-orchestrator-service#2", sha: "b".repeat(40) },
    ];
    await dispatchAfterMergeTools(
      failingDeps,
      commits,
      NODE,
      ["ci.yml"],
      "T1",
      ATTRIBUTES,
    );
    const journal = parseToolRunJournal(lines.join("\n"));
    for (const mc of commits) {
      const identifier = toolRunIdentifier(
        NODE.id,
        "afterMerge",
        "ci.yml",
        mc.sha,
      );
      const { open, close } = findToolRun(journal, identifier);
      expect(open).toBeNull();
      expect(close?.verdict).toBe("none");
    }
  });
});
