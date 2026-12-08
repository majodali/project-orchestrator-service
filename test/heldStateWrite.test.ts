import { describe, expect, it, vi } from "vitest";

import { HeldStateStore } from "../src/heldState/heldStateStore.js";
import { STATE_PATH, StateStore } from "../src/model/store.js";
import {
  FakeMirrorQueue,
  FakeVersionObjectStore,
  FakeVersionTable,
} from "./support/heldState.js";
import { FakeRepository, NOW } from "./support/view.js";
import { node, stateJson } from "./support/states.js";

/**
 * `StateStore`'s own side of the held state (node P2-N025, C4; this
 * node, P2-N190): called only after `write`'s own git commit already
 * succeeded, never in its place (criterion 10 — `checkState` and the
 * commit are entirely unaffected by whether a held writer is
 * configured), and never able to fail the write it follows
 * (criterion 17's `mirror`, "beside today's git write").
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

function held(): {
  store: HeldStateStore;
  table: FakeVersionTable;
  objects: FakeVersionObjectStore;
  queue: FakeMirrorQueue;
} {
  const table = new FakeVersionTable();
  const objects = new FakeVersionObjectStore();
  const queue = new FakeMirrorQueue();
  return {
    store: new HeldStateStore(table, objects, queue),
    table,
    objects,
    queue,
  };
}

describe("StateStore.write and the held state (HELD_STATE=mirror)", () => {
  it("records the commit's version beside the git write, after it: the same sha, state and the one journal line this write made", async () => {
    const repo = repoWithState();
    const { store: writer, table, objects, queue } = held();
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
      held: writer,
    });

    const result = await store.write("a write", (state) => {
      state.nodes[0]!.note = "touched";
      return { task: null, node: "P2-N001", session: null, note: "touched" };
    });

    const item = await table.read(`${repo.owner}/${repo.repo}`);
    expect(item).not.toBeNull();
    expect(item!.version).toBe(1);
    expect(item!.mirroredVersion).toBe(1);
    expect(item!.lastMirroredSha).toBe(result.sha);
    expect(queue.messages).toEqual([
      { owner: repo.owner, repo: repo.repo, version: 1 },
    ]);
    const payload = await objects.getVersion(repo.owner, repo.repo, 1);
    expect(payload.sha).toBe(result.sha);
    expect(JSON.parse(payload.state).nodes[0].note).toBe("touched");
  });

  it("takes a version for each write, in order", async () => {
    const repo = repoWithState();
    const { store: writer, queue } = held();
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
      held: writer,
    });

    await store.write("first", (state) => {
      state.nodes[0]!.note = "one";
      return { task: null, node: "P2-N001", session: null, note: "one" };
    });
    await store.write("second", (state) => {
      state.nodes[0]!.note = "two";
      return { task: null, node: "P2-N001", session: null, note: "two" };
    });

    expect(queue.messages.map((m) => m.version)).toEqual([1, 2]);
  });

  it("criterion 10: checkState still refuses a violating mutation before any version is taken or any commit made", async () => {
    const repo = repoWithState();
    const { store: writer, table, queue } = held();
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
      held: writer,
    });

    await expect(
      store.write("a bad write", (state) => {
        // An unknown parent is a violation checkState refuses.
        state.nodes[0]!.parent = "P9-N999";
        return { task: null, node: "P2-N001", session: null, note: "bad" };
      }),
    ).rejects.toThrow();

    expect(repo.commits).toHaveLength(0);
    expect(await table.read(`${repo.owner}/${repo.repo}`)).toBeNull();
    expect(queue.messages).toHaveLength(0);
  });

  it("writes nothing to the held state, and does not fail, when no held writer is configured (criterion 17, off)", async () => {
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

    expect(result.sha).toBeDefined();
    expect(repo.commits).toHaveLength(1);
  });

  it("never throws, and still returns the commit, when the held writer fails", async () => {
    // Node P2-N266 (criteria 1 and 3) changed this failure's own
    // record: a structured `service-error` line on `console.log`
    // rather than free text on `console.error`, and one more commit
    // — the journal line that error appends alongside it (never a
    // second `state.json` write).
    const repo = repoWithState();
    const failingHeld = {
      recordMirrored: vi
        .fn()
        .mockRejectedValue(new Error("DynamoDB is unavailable")),
    };
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
      held: failingHeld,
    });
    const logged: unknown[] = [];
    const logSpy = vi.spyOn(console, "log").mockImplementation((line) => {
      logged.push(JSON.parse(String(line)));
    });

    const result = await store.write("a write", (state) => {
      state.nodes[0]!.note = "touched";
      return { task: null, node: "P2-N001", session: null, note: "touched" };
    });

    expect(result.sha).toBeDefined();
    expect(repo.commits).toHaveLength(2);
    expect(logged).toContainEqual(
      expect.objectContaining({ event: "service-error", step: "held-state" }),
    );
    logSpy.mockRestore();
  });

  it("takes a held-state version for a journal-only appendJournalLine commit too (P2-N226, criterion 1)", async () => {
    const repo = repoWithState();
    const { store: writer, table, objects, queue } = held();
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
      held: writer,
    });

    const result = await store.appendJournalLine("a journal-only write", () =>
      JSON.stringify({ event: "fired" }),
    );

    const item = await table.read(`${repo.owner}/${repo.repo}`);
    expect(item).not.toBeNull();
    expect(item!.version).toBe(1);
    expect(item!.mirroredVersion).toBe(1);
    expect(item!.lastMirroredSha).toBe(result.sha);
    expect(queue.messages).toEqual([
      { owner: repo.owner, repo: repo.repo, version: 1 },
    ]);
    const payload = await objects.getVersion(repo.owner, repo.repo, 1);
    expect(payload.sha).toBe(result.sha);
    // The state is unchanged by a journal-only commit: the version's
    // payload carries the same document that was already at the head.
    expect(JSON.parse(payload.state)).toEqual(baseState());
  });

  it("criterion 3: appendJournalLine makes no extra read, and takes no version, with no held writer configured (the setting off)", async () => {
    const repo = repoWithState();
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });

    const result = await store.appendJournalLine("a journal-only write", () =>
      JSON.stringify({ event: "fired" }),
    );

    expect(result.sha).toBeDefined();
    expect(repo.commits).toHaveLength(1);
    expect(repo.readCalls.some((c) => c.path === STATE_PATH)).toBe(false);
  });

  it("never throws, and still commits the journal, when the held writer fails on an appendJournalLine commit", async () => {
    // Node P2-N266 (criteria 1 and 3): see the `store.write` case
    // above for why this now carries two commits and a `console.log`
    // line rather than one commit and a `console.error` call.
    const repo = repoWithState();
    const failingHeld = {
      recordMirrored: vi
        .fn()
        .mockRejectedValue(new Error("DynamoDB is unavailable")),
    };
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
      held: failingHeld,
    });
    const logged: unknown[] = [];
    const logSpy = vi.spyOn(console, "log").mockImplementation((line) => {
      logged.push(JSON.parse(String(line)));
    });

    const result = await store.appendJournalLine("a journal-only write", () =>
      JSON.stringify({ event: "fired" }),
    );

    expect(result.sha).toBeDefined();
    expect(repo.commits).toHaveLength(2);
    expect(logged).toContainEqual(
      expect.objectContaining({ event: "service-error", step: "held-state" }),
    );
    logSpy.mockRestore();
  });

  it("criterion 4: a write, a journal-only action and another write mirror three consecutive versions in order", async () => {
    const repo = repoWithState();
    const { store: writer, queue } = held();
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
      held: writer,
    });

    await store.write("first", (state) => {
      state.nodes[0]!.note = "one";
      return { task: null, node: "P2-N001", session: null, note: "one" };
    });
    await store.appendJournalLine("a journal-only write", () =>
      JSON.stringify({ event: "fired" }),
    );
    await store.write("second", (state) => {
      state.nodes[0]!.note = "two";
      return { task: null, node: "P2-N001", session: null, note: "two" };
    });

    expect(queue.messages.map((m) => m.version)).toEqual([1, 2, 3]);
  });
});
