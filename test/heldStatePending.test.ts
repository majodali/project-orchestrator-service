import { describe, expect, it, vi } from "vitest";

import { HeldStateStore } from "../src/heldState/heldStateStore.js";
import { HeldStatePendingError } from "../src/heldState/heldStateStore.js";
import { StateStore } from "../src/model/store.js";
import {
  FakeMirrorQueue,
  FakeVersionObjectStore,
  FakeVersionTable,
} from "./support/heldState.js";
import { FakeRepository, NOW } from "./support/view.js";
import { node, stateJson } from "./support/states.js";

/**
 * `StateStore.write` and a pending mirror (node P2-N025, C4, rule 3,
 * "nothing irreversible against an unmirrored version"; this node,
 * P2-N193, criterion 13): today, under `HELD_STATE=mirror`,
 * `HeldStateStore.recordMirrored` always takes `mirroredVersion`
 * level with `version` in the same act, so a project's record is
 * never actually behind (test/heldStateWrite.test.ts). These tests
 * force the lagging case directly on the fake table — the same way
 * test/mirror.test.ts proves the consumer's own retry — to exercise
 * the refusal `on` (P2-N195) will otherwise need unproven.
 */

const PROJECT = "majodali/project-orchestrator";
const SERVICE_REPO = "majodali/project-orchestrator-service";

function baseState() {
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

function repoWithState(): FakeRepository {
  const repo = new FakeRepository();
  repo.heads.set("main", "a".repeat(40));
  repo.setFile(
    "a".repeat(40),
    "orchestration/state.json",
    stateJson(baseState()),
  );
  return repo;
}

function pendingHeldStore(): HeldStateStore {
  const table = new FakeVersionTable();
  table.items.set(PROJECT, {
    version: 2,
    mirroredVersion: 1,
    lastMirroredSha: "b".repeat(40),
    currentKey: `state/${PROJECT}/2.json`,
  });
  return new HeldStateStore(
    table,
    new FakeVersionObjectStore(),
    new FakeMirrorQueue(),
  );
}

describe("StateStore.write refuses while the record is behind (criterion 13)", () => {
  it("throws HeldStatePendingError naming the pending version, the mirrored version, and the project, with nothing committed", async () => {
    const repo = repoWithState();
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
      held: pendingHeldStore(),
    });

    const attempt = store.write("a write", (state) => {
      state.nodes[0]!.note = "touched";
      return { task: null, node: "P2-N001", session: null, note: "touched" };
    });

    await expect(attempt).rejects.toThrow(HeldStatePendingError);
    await expect(attempt).rejects.toThrow(/majodali\/project-orchestrator/);
    await expect(attempt).rejects.toThrow(/\b2\b/);
    await expect(attempt).rejects.toThrow(/\b1\b/);
    expect(repo.commits).toHaveLength(0);
  });

  it("never runs the write's own step — a merge, or opening a pull request — while the record is behind", async () => {
    const repo = repoWithState();
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
      held: pendingHeldStore(),
    });
    const step = vi.fn();

    await expect(
      store.write(
        "a write",
        (state) => {
          state.nodes[0]!.note = "touched";
          return {
            task: null,
            node: "P2-N001",
            session: null,
            note: "touched",
          };
        },
        step,
      ),
    ).rejects.toThrow(HeldStatePendingError);
    expect(step).not.toHaveBeenCalled();
    expect(repo.commits).toHaveLength(0);
  });

  it("is not retried as a conflict: the error is not a GitConflictError", async () => {
    const repo = repoWithState();
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
      held: pendingHeldStore(),
    });

    try {
      await store.write("a write", (state) => {
        state.nodes[0]!.note = "touched";
        return {
          task: null,
          node: "P2-N001",
          session: null,
          note: "touched",
        };
      });
      expect.unreachable("expected a HeldStatePendingError");
    } catch (err) {
      expect(err).toBeInstanceOf(HeldStatePendingError);
      // One attempt only: a real conflict retries (test/heldStateWrite.test.ts
      // exercises that path), but this is a hard stop, not a lost race.
      expect(repo.commits).toHaveLength(0);
    }
  });
});

describe("StateStore.write names the held version on its answer (criterion 13)", () => {
  it("names the version and that it is mirrored, once the record has caught up", async () => {
    const repo = repoWithState();
    const table = new FakeVersionTable();
    const held = new HeldStateStore(
      table,
      new FakeVersionObjectStore(),
      new FakeMirrorQueue(),
    );
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
      held,
    });

    const result = await store.write("a write", (state) => {
      state.nodes[0]!.note = "touched";
      return { task: null, node: "P2-N001", session: null, note: "touched" };
    });

    expect(result.heldVersion).toBe(1);
    expect(result.heldMirrored).toBe(true);
  });

  it("names nothing when no held state is configured", async () => {
    const repo = repoWithState();
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });

    const result = await store.write("a write", (state) => {
      state.nodes[0]!.note = "touched";
      return { task: null, node: "P2-N001", session: null, note: "touched" };
    });

    expect(result.heldVersion).toBeUndefined();
    expect(result.heldMirrored).toBeUndefined();
  });

  it("proceeds, and names nothing, with a minimal held writer that carries no status (a test double exercising only recordMirrored)", async () => {
    const repo = repoWithState();
    const minimalHeld = {
      recordMirrored: vi.fn().mockResolvedValue({ version: 1 }),
    };
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
      held: minimalHeld,
    });

    const result = await store.write("a write", (state) => {
      state.nodes[0]!.note = "touched";
      return { task: null, node: "P2-N001", session: null, note: "touched" };
    });

    expect(repo.commits).toHaveLength(1);
    expect(result.heldVersion).toBeUndefined();
    expect(result.heldMirrored).toBeUndefined();
  });
});
