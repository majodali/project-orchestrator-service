import { describe, expect, it } from "vitest";

import type {
  CheckRun,
  CheckRunsReader,
} from "../src/planRegister/commitChecks.js";
import type {
  CommitReader,
  ResolvedCommit,
} from "../src/planRegister/registerFetcher.js";
import {
  appendMergeWatchLines,
  runMergeWatchCheck,
  type FireRuntime,
} from "../src/fire/run.js";
import { parseJournal } from "../src/fire/ledger.js";
import { MERGE_WATCH_READ_CAP } from "../src/fire/mergeWatch.js";
import { StateStore } from "../src/model/store.js";
import type { State } from "../src/model/schema.js";
import { FakeRepository, NOW, SHA_A } from "./support/view.js";
import { node, stateJson } from "./support/states.js";

/**
 * The merge watch and its report (P2-N080, C1): `runMergeWatchCheck`,
 * the I/O around `decideWatches`, against a fake journal, a fake
 * `CheckRunsReader` and a fake `CommitReader` — never a real GitHub
 * call. No token here is real (every one contains the word `fake`).
 */

const PROJECT = "majodali/project-orchestrator";
const SERVICE_REPO = "majodali/project-orchestrator-service";
const SHA_1 = "1".repeat(40);

function baseState(nodeId = "P2-N001"): State {
  return {
    schema: 0,
    project: PROJECT,
    nodes: [
      node({
        id: nodeId,
        title: "A merged node",
        stage: "done",
        done: "2026-10-30",
      }),
    ],
    tasks: [],
    decisions: [],
  };
}

function repoWith(state: State, journalLines: string[] = []): FakeRepository {
  const repo = new FakeRepository();
  repo.heads.set("main", SHA_A);
  repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
  repo.setFile(
    SHA_A,
    "orchestration/journal.jsonl",
    journalLines.map((l) => `${l}\n`).join(""),
  );
  return repo;
}

function mergeWatchLine(
  opts: Partial<{
    ts: string;
    repository: string;
    sha: string;
    pr: string;
    node: string;
  }> = {},
): string {
  return JSON.stringify({
    event: "merge-watch",
    ts: opts.ts ?? NOW.toISOString(),
    repository: opts.repository ?? SERVICE_REPO,
    sha: opts.sha ?? SHA_1,
    pr: opts.pr ?? `${SERVICE_REPO}#1`,
    node: opts.node ?? "P2-N001",
    task: null,
    session: null,
  });
}

function fakeChecks(answer: CheckRun[] | (() => Promise<CheckRun[]>)): {
  checks: CheckRunsReader;
  calls: number[];
} {
  const calls: number[] = [];
  const checks: CheckRunsReader = {
    async listCheckRuns() {
      calls.push(calls.length);
      if (typeof answer === "function") return answer();
      return answer;
    },
  };
  return { checks, calls };
}

function fakeCommitReader(resolved: ResolvedCommit): CommitReader {
  return {
    owner: "majodali",
    repo: "x",
    async resolveRef() {
      return resolved;
    },
    async readFileAtSha() {
      throw new Error("not needed by this test");
    },
  };
}

function runtimeFor(
  repo: FakeRepository,
  checks: CheckRunsReader,
  commitReader: CommitReader = fakeCommitReader({ ref: "main", sha: SHA_1 }),
  now: () => Date = () => NOW,
): FireRuntime {
  return {
    settingsReader: repo,
    getToken: async () => "sk-ant-oat01-fake",
    fire: async () => {
      throw new Error("the merge watch never fires a task");
    },
    now,
    getCommitChecks: () => checks,
    getCommitReader: () => commitReader,
  };
}

function stateAt(repo: FakeRepository): State {
  return JSON.parse(
    repo.files.get(repo.heads.get("main")!)!.get("orchestration/state.json")!,
  ) as State;
}

function journalAt(repo: FakeRepository): string {
  return repo.files
    .get(repo.heads.get("main")!)!
    .get("orchestration/journal.jsonl")!;
}

const PASSING: CheckRun[] = [
  { name: "CI", status: "completed", conclusion: "success", detailsUrl: null },
];
const FAILING: CheckRun[] = [
  {
    name: "CI",
    status: "completed",
    conclusion: "failure",
    detailsUrl:
      "https://github.com/majodali/project-orchestrator-service/actions/runs/1",
  },
];
const RUNNING: CheckRun[] = [
  { name: "CI", status: "in_progress", conclusion: null, detailsUrl: null },
];

describe("runMergeWatchCheck", () => {
  it("makes no GitHub call and commits nothing when no watch is open", async () => {
    const repo = repoWith(baseState());
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });
    const { checks, calls } = fakeChecks(PASSING);
    await runMergeWatchCheck(store, runtimeFor(repo, checks), {
      session: null,
    });
    expect(calls).toHaveLength(0);
    expect(repo.commits).toHaveLength(0);
  });

  it("closes a passing watch quietly, and never reconsiders it", async () => {
    const mergedAt = new Date(NOW.getTime() - 5 * 60_000).toISOString();
    const repo = repoWith(baseState(), [mergeWatchLine({ ts: mergedAt })]);
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });
    const { checks, calls } = fakeChecks(PASSING);
    const runtime = runtimeFor(repo, checks);

    await runMergeWatchCheck(store, runtime, { session: "s1" });
    const closes = parseJournal(journalAt(repo)).mergeWatchCloses;
    expect(closes).toHaveLength(1);
    expect(closes[0]).toMatchObject({
      event: "merge-watch-passed",
      repository: SERVICE_REPO,
      sha: SHA_1,
    });
    expect(stateAt(repo).decisions).toHaveLength(0);

    // A second check finds the watch already closed: no second read.
    await runMergeWatchCheck(store, runtime, { session: "s1" });
    expect(calls).toHaveLength(1);
  });

  it("closes a failing watch and opens exactly one decision naming the failing check and its run URL", async () => {
    const mergedAt = new Date(NOW.getTime() - 5 * 60_000).toISOString();
    const repo = repoWith(baseState(), [mergeWatchLine({ ts: mergedAt })]);
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });
    const { checks } = fakeChecks(FAILING);
    const commitReader = fakeCommitReader({ ref: "main", sha: SHA_1 });

    await runMergeWatchCheck(store, runtimeFor(repo, checks, commitReader), {
      session: "s1",
    });

    const closes = parseJournal(journalAt(repo)).mergeWatchCloses;
    expect(closes).toHaveLength(1);
    expect(closes[0]!.event).toBe("merge-watch-failed");

    const decisions = stateAt(repo).decisions;
    expect(decisions).toHaveLength(1);
    const d = decisions[0]!;
    expect(d.node).toBe("P2-N001");
    expect(d.question).toContain("Post-merge check failed");
    expect(d.question).toContain(SERVICE_REPO);
    expect(d.question).toContain(SHA_1);
    expect(d.question).toContain(`${SERVICE_REPO}#1`);
    expect(d.question).toContain("CI");
    expect(d.question).toContain(
      "https://github.com/majodali/project-orchestrator-service/actions/runs/1",
    );
    expect(d.question).toContain("still the default branch's head");
    expect(d.options).toEqual([
      "rerun the failed run",
      "add a node for the fix",
      "accept that the commit is not live",
    ]);
    expect(d.default).toBe("rerun the failed run");
    expect(d.chosen).toBeNull();
    expect(closes[0]!.decision).toBe(d.id);

    // The node the failed watch names stays done: nothing reopens it
    // and no hold is set on it (criterion 17).
    const n = stateAt(repo).nodes.find((x) => x.id === "P2-N001")!;
    expect(n.stage).toBe("done");
    expect(n.hold).toBeNull();
  });

  it("records each failing check, named and linked, on the closing line (P2-N080, C2)", async () => {
    const mergedAt = new Date(NOW.getTime() - 5 * 60_000).toISOString();
    const repo = repoWith(baseState(), [mergeWatchLine({ ts: mergedAt })]);
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });
    const { checks } = fakeChecks(FAILING);
    const commitReader = fakeCommitReader({ ref: "main", sha: SHA_1 });

    await runMergeWatchCheck(store, runtimeFor(repo, checks, commitReader), {
      session: "s1",
    });

    const closes = parseJournal(journalAt(repo)).mergeWatchCloses;
    expect(closes[0]!.failing).toEqual([
      {
        name: "CI",
        detailsUrl:
          "https://github.com/majodali/project-orchestrator-service/actions/runs/1",
      },
    ]);
  });

  it("opens no second decision when a failed watch's closing line did not land (the second guard)", async () => {
    const mergedAt = new Date(NOW.getTime() - 5 * 60_000).toISOString();
    const state = baseState();
    state.decisions.push({
      id: "D001",
      node: "P2-N001",
      question: `Post-merge check failed: repository ${SERVICE_REPO}, commit ${SHA_1}, pull request ${SERVICE_REPO}#1 merged, node P2-N001 completed. Failing: CI (no run URL). That commit is still the default branch's head.`,
      options: [
        "rerun the failed run",
        "add a node for the fix",
        "accept that the commit is not live",
      ],
      default: "rerun the failed run",
      chosen: null,
      decided: null,
      rationale: null,
      standing: false,
      source: null,
    });
    // The merge-watch line still stands with no closing line: as far
    // as the journal is concerned the watch is still open, as it would
    // be after a crash between opening the decision above and writing
    // the closing line that names it.
    const repo = repoWith(state, [mergeWatchLine({ ts: mergedAt })]);
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });
    const { checks } = fakeChecks(FAILING);

    await runMergeWatchCheck(store, runtimeFor(repo, checks), {
      session: null,
    });

    expect(stateAt(repo).decisions).toHaveLength(1); // no duplicate
    const closes = parseJournal(journalAt(repo)).mergeWatchCloses;
    expect(closes).toHaveLength(1);
    expect(closes[0]!.event).toBe("merge-watch-failed");
  });

  it("closes nothing inside the grace, even on no check run yet", async () => {
    const mergedAt = new Date(NOW.getTime() - 1 * 60_000).toISOString(); // 1 minute old
    const repo = repoWith(baseState(), [mergeWatchLine({ ts: mergedAt })]);
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });
    const { checks, calls } = fakeChecks([]); // no check run at all: "none"

    await runMergeWatchCheck(store, runtimeFor(repo, checks), {
      session: null,
    });

    expect(calls).toHaveLength(1); // still read, just not acted on
    expect(repo.commits).toHaveLength(0);
    const closes = parseJournal(journalAt(repo)).mergeWatchCloses;
    expect(closes).toHaveLength(0);
  });

  it("closes a watch with no check run silently, once past the verdict bound", async () => {
    const mergedAt = new Date(NOW.getTime() - 61 * 60_000).toISOString();
    const repo = repoWith(baseState(), [mergeWatchLine({ ts: mergedAt })]);
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });
    const { checks } = fakeChecks([]);

    await runMergeWatchCheck(store, runtimeFor(repo, checks), {
      session: null,
    });

    const closes = parseJournal(journalAt(repo)).mergeWatchCloses;
    expect(closes).toHaveLength(1);
    expect(closes[0]!.event).toBe("merge-watch-none");
    expect(stateAt(repo).decisions).toHaveLength(0);
  });

  it("closes a still-running watch unread, with one decision, once past the verdict bound", async () => {
    const mergedAt = new Date(NOW.getTime() - 61 * 60_000).toISOString();
    const repo = repoWith(baseState(), [mergeWatchLine({ ts: mergedAt })]);
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });
    const { checks } = fakeChecks(RUNNING);

    await runMergeWatchCheck(store, runtimeFor(repo, checks), {
      session: null,
    });

    const closes = parseJournal(journalAt(repo)).mergeWatchCloses;
    expect(closes).toHaveLength(1);
    expect(closes[0]).toMatchObject({
      event: "merge-watch-unread",
      reason: "running",
    });
    const decisions = stateAt(repo).decisions;
    expect(decisions).toHaveLength(1);
    expect(decisions[0]!.question).toContain("Post-merge check unread");
    expect(decisions[0]!.question).toContain("still running");
    expect(closes[0]!.decision).toBe(decisions[0]!.id);
  });

  it("reads at most the read cap, oldest merge first, and reports the rest left unread past the bound with one decision", async () => {
    const total = MERGE_WATCH_READ_CAP + 3;
    const lines: string[] = [];
    for (let i = 0; i < total; i += 1) {
      // Oldest first: index 0 is the oldest merge. The ones the cap
      // leaves unread (the last 3) are each past the verdict bound.
      const minutesAgo = total - i + 60;
      lines.push(
        mergeWatchLine({
          ts: new Date(NOW.getTime() - minutesAgo * 60_000).toISOString(),
          sha: i.toString(16).padStart(40, "0"),
          pr: `${SERVICE_REPO}#${i}`,
          node: "P2-N001",
        }),
      );
    }
    const repo = repoWith(baseState(), lines);
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });
    const { checks, calls } = fakeChecks(PASSING);

    await runMergeWatchCheck(store, runtimeFor(repo, checks), {
      session: null,
    });

    expect(calls).toHaveLength(MERGE_WATCH_READ_CAP);
    const closes = parseJournal(journalAt(repo)).mergeWatchCloses;
    const passed = closes.filter((c) => c.event === "merge-watch-passed");
    const unreadByCount = closes.filter(
      (c) => c.event === "merge-watch-unread" && c.reason === "count",
    );
    expect(passed).toHaveLength(MERGE_WATCH_READ_CAP);
    expect(unreadByCount).toHaveLength(3);

    const decisions = stateAt(repo).decisions;
    expect(decisions).toHaveLength(1);
    expect(decisions[0]!.question).toContain("3 merge watch");
    expect(decisions[0]!.node).toBeNull();
  });

  it("never fails the check, closes no watch and opens no decision when GitHub cannot be read", async () => {
    const mergedAt = new Date(NOW.getTime() - 5 * 60_000).toISOString();
    const repo = repoWith(baseState(), [mergeWatchLine({ ts: mergedAt })]);
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });
    const { checks } = fakeChecks(async () => {
      throw new Error("GitHub is unreachable");
    });

    await expect(
      runMergeWatchCheck(store, runtimeFor(repo, checks), { session: null }),
    ).resolves.toBeUndefined();

    expect(repo.commits).toHaveLength(0);
    expect(parseJournal(journalAt(repo)).mergeWatchCloses).toHaveLength(0);
    expect(stateAt(repo).decisions).toHaveLength(0);
  });
});

describe("appendMergeWatchLines", () => {
  it("opens one merge-watch line per merge commit, repository taken from the pull request ref", async () => {
    const repo = repoWith(baseState());
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });
    await appendMergeWatchLines(
      store,
      [
        { ref: `${SERVICE_REPO}#7`, sha: SHA_1 },
        { ref: `${PROJECT}#9`, sha: "2".repeat(40) },
      ],
      "P2-N001",
      "T100",
      "session-x",
      NOW,
    );
    const opens = parseJournal(journalAt(repo)).mergeWatchOpens;
    expect(opens).toHaveLength(2);
    expect(opens[0]).toMatchObject({
      repository: SERVICE_REPO,
      sha: SHA_1,
      pr: `${SERVICE_REPO}#7`,
      node: "P2-N001",
      task: "T100",
      session: "session-x",
    });
    expect(opens[1]).toMatchObject({
      repository: PROJECT,
      sha: "2".repeat(40),
    });
  });
});
