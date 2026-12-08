import { describe, expect, it } from "vitest";

import { runAfterMergeToolCheck, type FireRuntime } from "../src/fire/run.js";
import {
  parseToolRunJournal,
  toolRunIdentifier,
  toolRunLine,
} from "../src/toolRun/ledger.js";
import { journalPathFor, StateStore } from "../src/model/store.js";
import type { State } from "../src/model/schema.js";
import { FakeRepository, FakeToolRun, NOW, SHA_A } from "./support/view.js";
import { node, stateJson } from "./support/states.js";

/**
 * The after-merge tool point's own lazy verdict read (P6-N007, child
 * A4, docs/specs/p6-n007-tool-points-in-the-service.md, Criteria of
 * child A4, criteria 4 to 7): `runAfterMergeToolCheck`, the I/O
 * around the tool-run journal and a fake `ToolDispatch`/`ToolRunReader`
 * — never a real GitHub call. Dispatching at the merge itself is
 * test/toolRunAfterMergeDispatch.test.ts's; this file is the lazy
 * read, the grace, the bound, the cap and the decisions it opens.
 */

const PROJECT = "majodali/project-orchestrator";
const SERVICE_REPO = "majodali/project-orchestrator-service";
const NODE_ID = "P6-N059";
const SUBJECT_COMMIT = "a".repeat(40);

function baseState(): State {
  return {
    schema: 0,
    project: PROJECT,
    nodes: [
      node({
        id: NODE_ID,
        title: "The tool point after the merge",
        stage: "done",
        done: "2026-12-08",
        repository: SERVICE_REPO,
      }),
    ],
    tasks: [],
    decisions: [],
  };
}

function toolRunOpen(
  overrides: Partial<{
    ts: string;
    workflow: string;
    subjectCommit: string;
    identifier: string;
  }> = {},
): string {
  const workflow = overrides.workflow ?? "ci.yml";
  const subjectCommit = overrides.subjectCommit ?? SUBJECT_COMMIT;
  return toolRunLine({
    ts: overrides.ts ?? NOW.toISOString(),
    node: NODE_ID,
    task: "T1",
    point: "afterMerge",
    workflow,
    dispatchedRef: "main",
    refHeadSha: "f".repeat(40),
    subjectCommit,
    identifier:
      overrides.identifier ??
      toolRunIdentifier(NODE_ID, "afterMerge", workflow, subjectCommit),
  });
}

function repoWith(state: State, journalLines: string[] = []): FakeRepository {
  const repo = new FakeRepository();
  repo.heads.set("main", SHA_A);
  repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
  repo.setFile(
    SHA_A,
    journalPathFor(NOW),
    journalLines.map((l) => `${l}\n`).join(""),
  );
  return repo;
}

function runtimeFor(
  repo: FakeRepository,
  toolRun: FakeToolRun,
  now: () => Date = () => NOW,
): FireRuntime {
  return {
    settingsReader: repo,
    getToken: async () => "sk-ant-oat01-fake",
    fire: async () => {
      throw new Error("the after-merge tool check never fires a task");
    },
    now,
    getToolRun: () => toolRun,
  };
}

function journalAt(repo: FakeRepository): string {
  return repo.files.get(repo.heads.get("main")!)!.get(journalPathFor(NOW))!;
}

function stateAt(repo: FakeRepository): State {
  return JSON.parse(
    repo.files.get(repo.heads.get("main")!)!.get("orchestration/state.json")!,
  ) as State;
}

describe("runAfterMergeToolCheck", () => {
  it("makes no GitHub call and commits nothing when no run is open", async () => {
    const repo = repoWith(baseState());
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });
    const toolRun = new FakeToolRun();
    await runAfterMergeToolCheck(store, runtimeFor(repo, toolRun), {
      session: null,
    });
    expect(toolRun.reads).toHaveLength(0);
    expect(repo.commits).toHaveLength(0);
  });

  it("reads nothing within the grace: a run just dispatched is left for a later check", async () => {
    const repo = repoWith(baseState(), [
      toolRunOpen({ ts: NOW.toISOString() }),
    ]);
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });
    const toolRun = new FakeToolRun();
    await runAfterMergeToolCheck(store, runtimeFor(repo, toolRun), {
      session: null,
    });
    expect(toolRun.reads).toHaveLength(0);
  });

  it("closes a passing run quietly, and never reconsiders it", async () => {
    const mergedAt = new Date(NOW.getTime() - 5 * 60_000).toISOString();
    const repo = repoWith(baseState(), [toolRunOpen({ ts: mergedAt })]);
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });
    const toolRun = new FakeToolRun();
    toolRun.setVerdict("ci.yml", {
      state: "passed",
      runUrl: "https://github.com/majodali/x/actions/runs/1",
    });
    const runtime = runtimeFor(repo, toolRun);

    await runAfterMergeToolCheck(store, runtime, { session: "s1" });
    const closes = parseToolRunJournal(journalAt(repo)).closes;
    expect(closes).toHaveLength(1);
    expect(closes[0]!.verdict).toBe("passed");
    expect(stateAt(repo).decisions).toHaveLength(0);

    await runAfterMergeToolCheck(store, runtime, { session: "s1" });
    expect(toolRun.reads).toHaveLength(1);
  });

  it("closes a failing run and opens exactly one decision naming the workflow, the run URL and the conclusion", async () => {
    const mergedAt = new Date(NOW.getTime() - 5 * 60_000).toISOString();
    const repo = repoWith(baseState(), [toolRunOpen({ ts: mergedAt })]);
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });
    const toolRun = new FakeToolRun();
    toolRun.setVerdict("ci.yml", {
      state: "failed",
      runUrl: "https://github.com/majodali/x/actions/runs/2",
      conclusion: "failure",
    });

    await runAfterMergeToolCheck(store, runtimeFor(repo, toolRun), {
      session: "s1",
    });

    const closes = parseToolRunJournal(journalAt(repo)).closes;
    expect(closes).toHaveLength(1);
    expect(closes[0]!.verdict).toBe("failed");

    const decisions = stateAt(repo).decisions;
    expect(decisions).toHaveLength(1);
    const d = decisions[0]!;
    expect(d.node).toBe(NODE_ID);
    expect(d.question).toContain("Post-merge tool failed");
    expect(d.question).toContain("ci.yml");
    expect(d.question).toContain(
      "https://github.com/majodali/x/actions/runs/2",
    );
    expect(d.question).toContain("failure");
    expect(d.chosen).toBeNull();

    // The node stays done: nothing reopens it and no hold is set.
    const n = stateAt(repo).nodes.find((x) => x.id === NODE_ID)!;
    expect(n.stage).toBe("done");
    expect(n.hold).toBeNull();
  });

  it("does not close before the verdict bound: a run still pending within the bound stays open", async () => {
    const mergedAt = new Date(NOW.getTime() - 5 * 60_000).toISOString();
    const repo = repoWith(baseState(), [toolRunOpen({ ts: mergedAt })]);
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });
    const toolRun = new FakeToolRun();
    toolRun.setVerdict("ci.yml", { state: "pending", found: true });

    await runAfterMergeToolCheck(store, runtimeFor(repo, toolRun), {
      session: "s1",
    });
    expect(parseToolRunJournal(journalAt(repo)).closes).toHaveLength(0);
    expect(stateAt(repo).decisions).toHaveLength(0);
  });

  it("closes unread, with a report, when a run is still running past the verdict bound", async () => {
    const mergedAt = new Date(NOW.getTime() - 61 * 60_000).toISOString();
    const repo = repoWith(baseState(), [toolRunOpen({ ts: mergedAt })]);
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });
    const toolRun = new FakeToolRun();
    toolRun.setVerdict("ci.yml", { state: "pending", found: true });

    await runAfterMergeToolCheck(store, runtimeFor(repo, toolRun), {
      session: "s1",
    });

    const closes = parseToolRunJournal(journalAt(repo)).closes;
    expect(closes).toHaveLength(1);
    expect(closes[0]!.verdict).toBe("unread");
    expect(closes[0]!.runUrl).toBeUndefined();
    expect(closes[0]!.conclusion).toBeUndefined();

    const decisions = stateAt(repo).decisions;
    expect(decisions).toHaveLength(1);
    expect(decisions[0]!.question).toContain("Post-merge tool unread");
    expect(decisions[0]!.question).toContain("ci.yml");
  });

  it("closes none, silently, when no run was ever found past the verdict bound", async () => {
    const mergedAt = new Date(NOW.getTime() - 61 * 60_000).toISOString();
    const repo = repoWith(baseState(), [toolRunOpen({ ts: mergedAt })]);
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });
    const toolRun = new FakeToolRun();
    toolRun.setVerdict("ci.yml", { state: "pending", found: false });

    await runAfterMergeToolCheck(store, runtimeFor(repo, toolRun), {
      session: "s1",
    });

    const closes = parseToolRunJournal(journalAt(repo)).closes;
    expect(closes).toHaveLength(1);
    expect(closes[0]!.verdict).toBe("none");
    expect(stateAt(repo).decisions).toHaveLength(0);
  });

  it("caps how many runs it reads per check, oldest merge first, batching the cap's own overflow into one decision", async () => {
    const mergedAt = new Date(NOW.getTime() - 61 * 60_000).toISOString();
    const lines: string[] = [];
    for (let i = 0; i < 12; i++) {
      lines.push(
        toolRunOpen({
          ts: new Date(new Date(mergedAt).getTime() + i * 1000).toISOString(),
          workflow: `ci-${i}.yml`,
          subjectCommit: `${i}`.repeat(40).slice(0, 40),
        }),
      );
    }
    const repo = repoWith(baseState(), lines);
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });
    const toolRun = new FakeToolRun();
    for (let i = 0; i < 12; i++) {
      toolRun.setVerdict(`ci-${i}.yml`, { state: "pending", found: true });
    }

    await runAfterMergeToolCheck(store, runtimeFor(repo, toolRun), {
      session: "s1",
    });

    // Only the 10 admitted (oldest) runs are read at all.
    expect(toolRun.reads).toHaveLength(10);
    const closes = parseToolRunJournal(journalAt(repo)).closes;
    // The 10 admitted ones close unread (each with its own report);
    // the 2 left over by the cap close unread too, with no GitHub
    // call, batched into one report rather than one per run.
    expect(closes).toHaveLength(12);
    expect(closes.every((c) => c.verdict === "unread")).toBe(true);

    const decisions = stateAt(repo).decisions;
    // 10 individual reports plus one batched cap report.
    expect(decisions).toHaveLength(11);
    const capReport = decisions.find((d) =>
      d.question.includes("the read cap"),
    );
    expect(capReport).toBeDefined();
    expect(capReport!.node).toBeNull();
    expect(capReport!.question).toContain("2 after-merge tool run(s) unread");
  });
});
