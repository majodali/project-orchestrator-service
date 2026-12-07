import { describe, expect, it } from "vitest";

import type { FireResponse } from "../src/fire/client.js";
import { runFireCheck, type FireRuntime } from "../src/fire/run.js";
import {
  FROZEN_JOURNAL_PATH,
  isWritablePath,
  journalPathFor,
  STATE_PATH,
  StateStore,
} from "../src/model/store.js";
import type { State } from "../src/model/schema.js";
import { FakeRepository, NOW, SHA_A } from "./support/view.js";
import { node, stateJson } from "./support/states.js";

/**
 * The journal bounded by calendar month (P2-N133, part C1 of
 * P2-N025): a write reads and commits only the current month's
 * journal file; the pre-rotation journal is frozen, readable but
 * never written again; and the fire ledger's read still crosses a
 * month boundary to find a line in an earlier period.
 */

const PROJECT = "majodali/project-orchestrator";
const SERVICE_REPO = "majodali/project-orchestrator-service";

function baseState(): State {
  return {
    schema: 0,
    project: PROJECT,
    nodes: [
      node({
        id: "P2-N001",
        title: "A node that offers execute",
        stage: "specified",
        repository: SERVICE_REPO,
      }),
    ],
    tasks: [],
    decisions: [],
  };
}

describe("journalPathFor and isWritablePath", () => {
  it("names the current calendar month's file, in UTC", () => {
    expect(journalPathFor(new Date("2026-10-30T23:59:59Z"))).toBe(
      "orchestration/journal/2026-10.jsonl",
    );
    expect(journalPathFor(new Date("2026-01-01T00:00:00Z"))).toBe(
      "orchestration/journal/2026-01.jsonl",
    );
  });

  it("allows the state file, the three renderings, a calendar-month journal file and a review-round file, and nothing else", () => {
    expect(isWritablePath(STATE_PATH)).toBe(true);
    expect(isWritablePath("orchestration/journal/2026-10.jsonl")).toBe(true);
    expect(isWritablePath("orchestration/journal/2099-12.jsonl")).toBe(true);
    expect(isWritablePath(FROZEN_JOURNAL_PATH)).toBe(false);
    expect(isWritablePath("orchestration/journal/2026-10.json")).toBe(false);
    expect(isWritablePath("orchestration/journal/notamonth.jsonl")).toBe(false);
    expect(isWritablePath("orchestration/journal/2026-10/extra.jsonl")).toBe(
      false,
    );
  });

  it("allows a review-round file under orchestration/reviews/, by its own pattern alone (P6-N052)", () => {
    expect(isWritablePath("orchestration/reviews/P6-N052/1-T990.md")).toBe(
      true,
    );
    expect(isWritablePath("orchestration/reviews/P2-N001/12-T1003.md")).toBe(
      true,
    );
    expect(isWritablePath("orchestration/reviews/P6-N052/1-T990.txt")).toBe(
      false,
    );
    expect(isWritablePath("orchestration/reviews/P6-N052/round1-T990.md")).toBe(
      false,
    );
    expect(isWritablePath("orchestration/reviews/P6-N052/1-T9.md")).toBe(false);
    expect(isWritablePath("orchestration/reviews/not-a-node/1-T990.md")).toBe(
      false,
    );
  });
});

describe("StateStore.write, after the rotation", () => {
  function repoWithHistory(): FakeRepository {
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_A);
    repo.setFile(SHA_A, STATE_PATH, stateJson(baseState()));
    // The pre-rotation journal: large, frozen, and never read or
    // written by `write` again.
    const frozenLine = JSON.stringify({
      ts: "2026-08-25T00:00:00Z",
      event: "state-written",
      task: null,
      node: null,
      session: null,
      note: "x",
    });
    repo.setFile(
      SHA_A,
      FROZEN_JOURNAL_PATH,
      Array.from({ length: 1000 }, () => frozenLine).join("\n") + "\n",
    );
    // Two earlier rotated months, each with their own history: their
    // size must not affect what a write today reads or commits
    // (criterion 1).
    const oldLine = JSON.stringify({
      ts: "2026-09-01T00:00:00Z",
      event: "state-written",
      task: null,
      node: null,
      session: null,
      note: "an earlier month",
    });
    repo.setFile(
      SHA_A,
      "orchestration/journal/2026-08.jsonl",
      Array.from({ length: 500 }, () => oldLine).join("\n") + "\n",
    );
    repo.setFile(
      SHA_A,
      "orchestration/journal/2026-09.jsonl",
      Array.from({ length: 500 }, () => oldLine).join("\n") + "\n",
    );
    // This month's file, small, with one line already in it.
    repo.setFile(
      SHA_A,
      journalPathFor(NOW),
      JSON.stringify({
        ts: "2026-10-01T00:00:00Z",
        event: "state-written",
        task: null,
        node: null,
        session: null,
        note: "earlier this month",
      }) + "\n",
    );
    return repo;
  }

  it("commits only the current month's journal file, never the frozen one or an older month's, however much history they hold (criteria 1 and 2)", async () => {
    const repo = repoWithHistory();
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });

    await store.write("a write", (state) => {
      state.nodes[0]!.note = "touched";
      return { task: null, node: "P2-N001", session: null, note: "touched" };
    });

    expect(repo.commits).toHaveLength(1);
    const files = repo.commits[0]!.files;
    expect([...files.keys()].sort()).toEqual(
      [
        "docs/backlog.md",
        "docs/plan-register.md",
        "docs/plan.md",
        journalPathFor(NOW),
        "orchestration/state.json",
      ].sort(),
    );
    // Only two lines in the committed journal file: the one already
    // there this month, and the new one — not the 1000 frozen lines
    // or the 1000 lines of the two older months.
    expect(files.get(journalPathFor(NOW))!.trim().split("\n")).toHaveLength(2);

    // The read never touched the frozen file or the older months
    // either: the byte cost of a write does not grow with how many
    // periods exist (criterion 1).
    const readPaths = repo.readCalls.map((c) => c.path);
    expect(readPaths).not.toContain(FROZEN_JOURNAL_PATH);
    expect(readPaths).not.toContain("orchestration/journal/2026-08.jsonl");
    expect(readPaths).not.toContain("orchestration/journal/2026-09.jsonl");
    expect(readPaths).toContain(journalPathFor(NOW));
  });

  it("leaves the frozen journal exactly as it was: readable from git, never recommitted (criterion 2)", async () => {
    const repo = repoWithHistory();
    const frozenBefore = repo.files.get(SHA_A)!.get(FROZEN_JOURNAL_PATH)!;
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });

    const result = await store.write("a write", (state) => {
      state.nodes[0]!.note = "touched";
      return { task: null, node: "P2-N001", session: null, note: "touched" };
    });

    const frozenAfter = repo.files
      .get(repo.heads.get("main")!)!
      .get(FROZEN_JOURNAL_PATH)!;
    expect(frozenAfter).toBe(frozenBefore);
    expect(result.sha).not.toBe(SHA_A);
  });
});

describe("the fire ledger across a calendar-month boundary (criterion 3)", () => {
  const ENABLED_SETTINGS = {
    fire: {
      enabled: true,
      repositories: {
        [SERVICE_REPO]: {
          implementer: { trig: "trig_impl", secret: "fire/impl" },
        },
      },
    },
  };
  const OK_RESPONSE: FireResponse = {
    type: "routine_fire",
    claudeCodeSessionId: "session_fired",
    claudeCodeSessionUrl: "https://claude.ai/code/session_fired",
  };

  function repoWithLastMonthsBareFires(): FakeRepository {
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_A);
    repo.setFile(SHA_A, STATE_PATH, stateJson(baseState()));
    repo.setFile(
      SHA_A,
      "orchestration/orchestrator.json",
      JSON.stringify(ENABLED_SETTINGS),
    );
    // Two bare fires last month, nothing claimed since: this month's
    // own file (set below) starts empty, so the fire ledger only sees
    // them if it reads across the boundary.
    const firedLine = (ts: string) =>
      JSON.stringify({
        ts,
        event: "fired",
        node: "P2-N001",
        step: "execute",
        task: "trig_impl",
        session: null,
      });
    repo.setFile(
      SHA_A,
      "orchestration/journal/2026-09.jsonl",
      [
        firedLine("2026-09-28T10:00:00Z"),
        firedLine("2026-09-29T10:00:00Z"),
      ].join("\n") + "\n",
    );
    return repo;
  }

  it("finds last month's two bare fires and reports, rather than firing a third time, proving the read crosses the boundary", async () => {
    const repo = repoWithLastMonthsBareFires();
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });
    let fireCalls = 0;
    const runtime: FireRuntime = {
      settingsReader: repo,
      getToken: async () => "sk-ant-oat01-fake",
      fire: async () => {
        fireCalls += 1;
        return OK_RESPONSE;
      },
      now: () => NOW,
    };

    await runFireCheck(store, runtime, { session: null });

    // Not fired: if the ledger had missed September's file (reading
    // only October's, empty, current-month file) it would see no
    // bare fires since the last close and would fire again instead.
    expect(fireCalls).toBe(0);
    const state = JSON.parse(
      repo.files.get(repo.heads.get("main")!)!.get(STATE_PATH)!,
    ) as State;
    const reports = state.decisions.filter(
      (d) =>
        d.node === "P2-N001" &&
        d.question.startsWith("Fire: too many bare attempts"),
    );
    expect(reports).toHaveLength(1);
  });
});
