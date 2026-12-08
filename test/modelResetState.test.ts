import { describe, expect, it } from "vitest";

import { HeldStateStore } from "../src/heldState/heldStateStore.js";
import {
  journalPathFor,
  MAX_CONFLICT_RETRIES,
  previousMonth,
  ResetStateInvalidError,
  STATE_PATH,
  StateStore,
  WriteAttemptsExhaustedError,
} from "../src/model/store.js";
import {
  GitConflictError,
  type GitWriter,
} from "../src/planRegister/gitWriter.js";
import type { State } from "../src/model/schema.js";
import {
  FakeMirrorQueue,
  FakeVersionObjectStore,
  FakeVersionTable,
} from "./support/heldState.js";
import { FakeRepository, NOW, SHA_A } from "./support/view.js";
import { node, stateJson } from "./support/states.js";

/**
 * `StateStore.resetState` (P2-N196, specification §4, F5): `project_
 * reset`'s own entry point, which never reads or parses the base
 * state at the branch head, and which replaces (never appends to) the
 * current month's journal file and empties the previous month's when
 * it exists.
 */

const PROJECT = "majodali/orchestrator-preview";

function resetState(): State {
  return {
    schema: 0,
    project: PROJECT,
    nodes: [
      node({
        id: "P1-N001",
        title: "The reset leaf",
        stage: "specified",
        outcome: "A fresh fixture leaf a reset puts back.",
      }),
    ],
    tasks: [],
    decisions: [],
  };
}

function repoAtHead(stateAtHead: string | null): FakeRepository {
  const repo = new FakeRepository();
  repo.heads.set("main", SHA_A);
  if (stateAtHead !== null) {
    repo.setFile(SHA_A, STATE_PATH, stateAtHead);
  }
  return repo;
}

describe("StateStore.resetState", () => {
  it("commits the state file, the three renderings and a fresh current-month journal line, over a base state that does not even exist", async () => {
    const repo = repoAtHead(null);
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });

    const result = await store.resetState(
      "project_reset",
      stateJson(resetState()),
      { session: "session_reset", note: "reset by session_reset" },
    );

    expect(repo.commits).toHaveLength(1);
    const files = repo.commits[0]!.files;
    expect([...files.keys()].sort()).toEqual(
      [
        "docs/backlog.md",
        "docs/plan-register.md",
        "docs/plan.md",
        "orchestration/state.json",
        journalPathFor(NOW),
      ].sort(),
    );
    const written = JSON.parse(files.get(STATE_PATH)!) as State;
    expect(written.nodes[0]!.id).toBe("P1-N001");
    // Never read the base state at all: no read of STATE_PATH, since
    // there was none to read.
    expect(repo.readCalls.some((c) => c.path === STATE_PATH)).toBe(false);
    expect(result.sha).not.toBe(SHA_A);
  });

  it("succeeds over a base state that does not parse (D293's case)", async () => {
    const repo = repoAtHead("not json at all");
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });

    const result = await store.resetState(
      "project_reset",
      stateJson(resetState()),
      { session: "session_reset", note: "reset" },
    );

    expect(result.sha).not.toBe(SHA_A);
    expect(repo.readCalls.some((c) => c.path === STATE_PATH)).toBe(false);
  });

  it("replaces the current month's journal file outright, with only the reset's own line, not appended to what was there", async () => {
    const repo = repoAtHead(null);
    repo.setFile(
      SHA_A,
      journalPathFor(NOW),
      JSON.stringify({
        ts: "2026-10-01T00:00:00Z",
        event: "state-written",
        task: null,
        node: null,
        session: null,
        note: "earlier this month, before the reset",
      }) + "\n",
    );
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });

    await store.resetState("project_reset", stateJson(resetState()), {
      session: "session_reset",
      note: "reset",
    });

    const committed = repo.commits[0]!.files.get(journalPathFor(NOW))!;
    const lines = committed.trim().split("\n");
    expect(lines).toHaveLength(1);
    const line = JSON.parse(lines[0]!) as Record<string, unknown>;
    expect(line.event).toBe("state-written");
    expect(line.session).toBe("session_reset");
    expect(line.task).toBeNull();
    expect(line.node).toBeNull();
  });

  it("empties the previous month's journal file when it exists at the base commit", async () => {
    const repo = repoAtHead(null);
    const lastMonthPath = journalPathFor(previousMonth(NOW));
    repo.setFile(
      SHA_A,
      lastMonthPath,
      JSON.stringify({
        ts: "2026-09-15T00:00:00Z",
        event: "state-written",
        task: null,
        node: null,
        session: null,
        note: "last month",
      }) + "\n",
    );
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });

    await store.resetState("project_reset", stateJson(resetState()), {
      session: "session_reset",
      note: "reset",
    });

    const files = repo.commits[0]!.files;
    expect(files.has(lastMonthPath)).toBe(true);
    expect(files.get(lastMonthPath)).toBe("");
  });

  it("never creates the previous month's journal file when it does not exist at the base commit", async () => {
    const repo = repoAtHead(null);
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });

    await store.resetState("project_reset", stateJson(resetState()), {
      session: "session_reset",
      note: "reset",
    });

    const files = repo.commits[0]!.files;
    const lastMonthPath = journalPathFor(previousMonth(NOW));
    expect(files.has(lastMonthPath)).toBe(false);
  });

  it("refuses a document that is not JSON, naming the findings, nothing committed", async () => {
    const repo = repoAtHead(null);
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });

    await expect(
      store.resetState("project_reset", "not json", {
        session: "session_reset",
        note: "reset",
      }),
    ).rejects.toThrow(ResetStateInvalidError);
    expect(repo.commits).toHaveLength(0);
  });

  it("refuses a document that parses but violates an invariant, nothing committed", async () => {
    const repo = repoAtHead(null);
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });
    const invalid: State = {
      schema: 0,
      project: PROJECT,
      nodes: [
        node({ id: "P1-N001", title: "x", stage: "identified" }),
        node({
          id: "P1-N001",
          title: "duplicate id node",
          stage: "identified",
        }),
      ],
      tasks: [],
      decisions: [],
    };

    await expect(
      store.resetState("project_reset", stateJson(invalid), {
        session: "session_reset",
        note: "reset",
      }),
    ).rejects.toThrow(ResetStateInvalidError);
    expect(repo.commits).toHaveLength(0);
  });

  it("retries once on a moved branch head, like write does", async () => {
    const repo = repoAtHead(null);
    let attempts = 0;
    const writer: GitWriter = {
      commitFiles: async (request) => {
        attempts += 1;
        if (attempts === 1) {
          throw new GitConflictError(
            request.branch,
            request.expectedHeadSha,
            "b".repeat(40),
          );
        }
        return repo.commitFiles(request);
      },
    };
    const store = new StateStore({
      reader: repo,
      writer,
      now: () => NOW,
      wait: async () => {},
    });

    const result = await store.resetState(
      "project_reset",
      stateJson(resetState()),
      { session: "session_reset", note: "reset" },
    );
    expect(attempts).toBe(2);
    expect(result.sha).not.toBe(SHA_A);
  });

  it("records the commit in the held state too, beside the marker, exactly as write's own attemptGitFirst does (criterion 17, so a reset leaves it current)", async () => {
    const repo = repoAtHead(null);
    const table = new FakeVersionTable();
    const objects = new FakeVersionObjectStore();
    const queue = new FakeMirrorQueue();
    const held = new HeldStateStore(table, objects, queue);
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
      held,
    });

    const result = await store.resetState(
      "project_reset",
      stateJson(resetState()),
      { session: "session_reset", note: "reset" },
    );

    const item = await table.read(`${repo.owner}/${repo.repo}`);
    expect(item).not.toBeNull();
    expect(item!.version).toBe(1);
    expect(item!.mirroredVersion).toBe(1);
    expect(item!.lastMirroredSha).toBe(result.sha);

    const payload = await objects.getVersion(repo.owner, repo.repo, 1);
    expect(JSON.parse(payload.state).nodes[0].id).toBe("P1-N001");
    expect(payload.sha).toBe(result.sha);
  });

  it("gives up once attempts are spent, not after one retry (P2-N176)", async () => {
    const repo = repoAtHead(null);
    let attempts = 0;
    const writer: GitWriter = {
      commitFiles: async (request) => {
        attempts += 1;
        throw new GitConflictError(
          request.branch,
          request.expectedHeadSha,
          "b".repeat(40),
        );
      },
    };
    const store = new StateStore({
      reader: repo,
      writer,
      now: () => NOW,
      wait: async () => {},
    });

    await expect(
      store.resetState("project_reset", stateJson(resetState()), {
        session: "session_reset",
        note: "reset",
      }),
    ).rejects.toThrow(WriteAttemptsExhaustedError);
    expect(attempts).toBe(MAX_CONFLICT_RETRIES);
  });
});
