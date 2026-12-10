import { describe, expect, it } from "vitest";

import { HeldStateStore } from "../src/heldState/heldStateStore.js";
import {
  HeldStateConflictError,
  HeldStateNotMirroredError,
  HeldStatePendingError,
} from "../src/heldState/heldStateStore.js";
import { processMirrorBatch } from "../src/heldState/mirror.js";
import type { MirrorDeps, MirrorRecord } from "../src/heldState/mirror.js";
import { STATE_PATH, StateStore } from "../src/model/store.js";
import {
  FakeCommitComparer,
  FakeMirrorQueue,
  FakeMirrorVisibility,
  FakeVersionObjectStore,
  FakeVersionTable,
} from "./support/heldState.js";
import { FakeRepository, FakeVersionMarker, NOW } from "./support/view.js";
import { node, stateJson } from "./support/states.js";

/**
 * `StateStore`'s answer under `HELD_STATE=on` (node P2-N025, C4; this
 * node, P2-N195): criterion 9 ("a write tool answers with no GitHub
 * round trip in the answer path") and criterion 17 (the cutover
 * leaves no window where neither copy is trustworthy). Every other
 * mechanic these tests lean on — the pending refusal (criterion 13,
 * test/heldStatePending.test.ts), the conflict retry (criterion 11,
 * test/heldStateStore.test.ts) and the mirror consumer itself
 * (criterion 12, test/mirror.test.ts) — is the verified work of the
 * children before this one; these tests exercise only what `on`
 * itself adds: no git call in `write`'s or a bare `read`'s own path,
 * and the refusal that keeps `on` from ever running ahead of a proven
 * `mirror`.
 */

const OWNER = "majodali";
const REPO = "project-orchestrator";
const PROJECT = `${OWNER}/${REPO}`;
const SHA_1 = "a".repeat(40);

function baseState() {
  return {
    schema: 0,
    project: PROJECT,
    nodes: [node({ id: "P1-N001", title: "A node", stage: "specified" })],
    tasks: [],
    decisions: [],
  };
}

/** A held state that already carries one mirrored version — `mirror`
 * proven, exactly what criterion 17 requires before `on` may answer
 * from it at all. */
function heldAfterOneMirroredWrite(): {
  held: HeldStateStore;
  table: FakeVersionTable;
  objects: FakeVersionObjectStore;
  queue: FakeMirrorQueue;
} {
  const table = new FakeVersionTable();
  const objects = new FakeVersionObjectStore();
  const queue = new FakeMirrorQueue();
  table.items.set(PROJECT, {
    version: 1,
    mirroredVersion: 1,
    lastMirroredSha: SHA_1,
    currentKey: `state/${PROJECT}/1.json`,
  });
  objects.objects.set(`${PROJECT}/1`, {
    version: 1,
    state: stateJson(baseState()),
    journalPath: "orchestration/journal/2026-12.jsonl",
    journalLine: '{"event":"state-written","note":"v1"}',
    message: "write version 1",
    sha: SHA_1,
  });
  return {
    held: new HeldStateStore(table, objects, queue),
    table,
    objects,
    queue,
  };
}

/** A `FakeRepository` instrumented so these tests can assert it is
 * never touched — the whole point of criterion 9. */
function untouchableRepo(): FakeRepository {
  return new FakeRepository(OWNER, REPO);
}

function counts(repo: FakeRepository) {
  return {
    resolve: repo.resolveCalls.length,
    read: repo.readCalls.length,
    commit: repo.commits.length,
  };
}

describe("StateStore.write under HELD_STATE=on (criterion 9)", () => {
  it("answers with no GitHub call at all: no resolve, no read, no commit", async () => {
    const repo = untouchableRepo();
    const { held, table, objects, queue } = heldAfterOneMirroredWrite();
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
      held,
      heldStateMode: "on",
    });

    const result = await store.write("a write", (state) => {
      state.nodes[0]!.note = "touched";
      return { task: null, node: "P1-N001", session: null, note: "touched" };
    });

    expect(counts(repo)).toEqual({ resolve: 0, read: 0, commit: 0 });
    // Nothing is mirrored yet: the answer cites the last *trustworthy*
    // commit (rule 3), never the pending version it just took.
    expect(result.sha).toBe(SHA_1);
    expect(result.parentSha).toBe(SHA_1);
    expect(result.branch).toBe("main");
    expect(result.heldVersion).toBe(2);
    expect(result.heldMirrored).toBe(false);

    const item = await table.read(PROJECT);
    expect(item).toEqual({
      version: 2,
      mirroredVersion: 1,
      lastMirroredSha: SHA_1,
      currentKey: `state/${PROJECT}/2.json`,
    });

    const payload = await objects.getVersion(OWNER, REPO, 2);
    expect(payload.sha).toBeUndefined();
    expect(JSON.parse(payload.state).nodes[0].note).toBe("touched");

    expect(queue.messages).toEqual([{ owner: OWNER, repo: REPO, version: 2 }]);
  });

  it("carries a verify close's review-round file into the pending payload, so the mirror can commit it (this node, '3 yes')", async () => {
    const repo = untouchableRepo();
    const { held, objects } = heldAfterOneMirroredWrite();
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
      held,
      heldStateMode: "on",
    });
    const reportFile = {
      path: "orchestration/reviews/P1-N001/1-T001.md",
      content: "Verified node: P1-N001\nStatus: closed\n",
    };

    await store.write("a write", (state) => {
      state.nodes[0]!.note = "touched";
      return {
        task: null,
        node: "P1-N001",
        session: null,
        note: "touched",
        reportFile,
      };
    });

    const payload = await objects.getVersion(OWNER, REPO, 2);
    expect(payload.reportFile).toEqual(reportFile);
  });

  it("writes the marker with the pending version it just took, sha unchanged (the spec's 'Then the marker')", async () => {
    const repo = untouchableRepo();
    const { held } = heldAfterOneMirroredWrite();
    const marker = new FakeVersionMarker();
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
      held,
      heldStateMode: "on",
      marker,
    });

    const result = await store.write("a write", (state) => {
      state.nodes[0]!.note = "touched";
      return { task: null, node: "P1-N001", session: null, note: "touched" };
    });

    expect(marker.writes).toHaveLength(1);
    const written = marker.writes[0]!;
    expect(written.owner).toBe(OWNER);
    expect(written.repo).toBe(REPO);
    expect(written.data.version).toBe(2);
    expect(written.data.sha).toBe(result.sha);
    expect(written.data.serviceSha).toBe(result.sha);
  });

  it("refuses outright, nothing read or taken, when the project has never mirrored a version", async () => {
    const repo = untouchableRepo();
    const table = new FakeVersionTable();
    const objects = new FakeVersionObjectStore();
    const queue = new FakeMirrorQueue();
    const held = new HeldStateStore(table, objects, queue);
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
      held,
      heldStateMode: "on",
    });

    await expect(
      store.write("a write", (state) => {
        state.nodes[0]!.note = "touched";
        return { task: null, node: "P1-N001", session: null, note: "touched" };
      }),
    ).rejects.toThrow(HeldStateNotMirroredError);

    expect(counts(repo)).toEqual({ resolve: 0, read: 0, commit: 0 });
    expect(await table.read(PROJECT)).toBeNull();
    expect(queue.messages).toEqual([]);
  });

  it("refuses outright when the item has no lastMirroredSha even though it reads as caught up (never reachable through write itself, guarded defensively)", async () => {
    const repo = untouchableRepo();
    const { held, table } = heldAfterOneMirroredWrite();
    table.items.set(PROJECT, {
      version: 1,
      mirroredVersion: 1,
      lastMirroredSha: null,
      currentKey: `state/${PROJECT}/1.json`,
    });
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
      held,
      heldStateMode: "on",
    });

    await expect(
      store.write("a write", (state) => {
        state.nodes[0]!.note = "touched";
        return { task: null, node: "P1-N001", session: null, note: "touched" };
      }),
    ).rejects.toThrow(HeldStateNotMirroredError);
  });

  it("the very next write on the same project is pending, exactly as criterion 13 already proves — on serializes to the mirror's own pace", async () => {
    const repo = untouchableRepo();
    const { held } = heldAfterOneMirroredWrite();
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
      held,
      heldStateMode: "on",
    });

    await store.write("first", (state) => {
      state.nodes[0]!.note = "one";
      return { task: null, node: "P1-N001", session: null, note: "one" };
    });

    await expect(
      store.write("second", (state) => {
        state.nodes[0]!.note = "two";
        return { task: null, node: "P1-N001", session: null, note: "two" };
      }),
    ).rejects.toThrow(HeldStatePendingError);
    expect(counts(repo)).toEqual({ resolve: 0, read: 0, commit: 0 });
  });

  it("retries a lost compare-and-set (another writer's takePending raced in first), with no git call across the retry", async () => {
    const repo = untouchableRepo();
    const { held, table } = heldAfterOneMirroredWrite();
    table.failTakePendingOnce.set(PROJECT, 1);
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
      held,
      heldStateMode: "on",
      wait: async () => {},
    });

    const result = await store.write("a write", (state) => {
      state.nodes[0]!.note = "touched";
      return { task: null, node: "P1-N001", session: null, note: "touched" };
    });

    expect(result.heldVersion).toBe(2);
    expect(table.takePendingCalls.length).toBe(2);
    expect(counts(repo)).toEqual({ resolve: 0, read: 0, commit: 0 });
  });

  it("the mirror consumer then lands it for real, and the following write is no longer pending", async () => {
    const repo = untouchableRepo();
    repo.heads.set("main", SHA_1);
    repo.setFile(SHA_1, STATE_PATH, stateJson(baseState()));
    const { held, table, objects, queue } = heldAfterOneMirroredWrite();
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
      held,
      heldStateMode: "on",
    });

    await store.write("a write", (state) => {
      state.nodes[0]!.note = "touched";
      return { task: null, node: "P1-N001", session: null, note: "touched" };
    });
    expect(queue.messages).toEqual([{ owner: OWNER, repo: REPO, version: 2 }]);

    const record: MirrorRecord = {
      messageId: "msg-1",
      receiptHandle: "receipt-1",
      body: JSON.stringify({ owner: OWNER, repo: REPO, version: 2 }),
      receiveCount: 1,
    };
    const deps: MirrorDeps = {
      table,
      objects,
      git: {
        readerFor: () => repo,
        writerFor: () => repo,
        comparerFor: () => new FakeCommitComparer(repo),
      },
      visibility: new FakeMirrorVisibility(),
    };
    const mirrorResult = await processMirrorBatch([record], deps);
    expect(mirrorResult.batchItemFailures).toEqual([]);
    expect(repo.commits).toHaveLength(1);

    const item = await table.read(PROJECT);
    expect(item!.mirroredVersion).toBe(2);
    expect(item!.lastMirroredSha).toBe(repo.commits[0]!.sha);

    // Pending no more: a third write now succeeds, answering from the
    // commit the mirror just made — with no git call of its own (the
    // one resolve/read/commit above are the mirror consumer's, not
    // this write's).
    const before = counts(repo);
    const third = await store.write("third", (state) => {
      state.nodes[0]!.note = "three";
      return { task: null, node: "P1-N001", session: null, note: "three" };
    });
    expect(third.sha).toBe(repo.commits[0]!.sha);
    expect(third.heldVersion).toBe(3);
    expect(counts(repo)).toEqual(before);
  });
});

describe("StateStore.read under HELD_STATE=on (criterion 9, 'a read straight after a write cannot miss it')", () => {
  it("a bare read answers the held state's own current content, with no GitHub call", async () => {
    const repo = untouchableRepo();
    const { held } = heldAfterOneMirroredWrite();
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
      held,
      heldStateMode: "on",
    });

    await store.write("a write", (state) => {
      state.nodes[0]!.note = "touched";
      return { task: null, node: "P1-N001", session: null, note: "touched" };
    });

    const read = await store.read();
    expect(counts(repo)).toEqual({ resolve: 0, read: 0, commit: 0 });
    expect(read.state!.nodes[0]!.note).toBe("touched");
    expect(read.sha).toBe(SHA_1);
    expect(read.heldVersion).toBe(2);
    expect(read.heldMirrored).toBe(false);
  });

  it("a read at an explicit ref still reads the record itself (rule 5), not the held state", async () => {
    const repo = untouchableRepo();
    repo.heads.set("main", SHA_1);
    repo.setFile(SHA_1, STATE_PATH, stateJson(baseState()));
    const { held } = heldAfterOneMirroredWrite();
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
      held,
      heldStateMode: "on",
    });

    const read = await store.read(SHA_1);
    expect(counts(repo)).toEqual({ resolve: 1, read: 1, commit: 0 });
    expect(read.heldVersion).toBeUndefined();
  });
});

describe("HELD_STATE=off or mirror: write and read are unchanged (criterion 17, 'turning the setting back restores today's path')", () => {
  it("heldStateMode left out behaves exactly as before this node: a real git commit, no held-first path", async () => {
    const repo = untouchableRepo();
    repo.heads.set("main", SHA_1);
    repo.setFile(SHA_1, STATE_PATH, stateJson(baseState()));
    const { held } = heldAfterOneMirroredWrite();
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
      held, // configured, but mode defaults to "off"
    });

    const result = await store.write("a write", (state) => {
      state.nodes[0]!.note = "touched";
      return { task: null, node: "P1-N001", session: null, note: "touched" };
    });

    expect(repo.commits).toHaveLength(1);
    expect(result.sha).toBe(repo.commits[0]!.sha);
    expect(result.heldVersion).toBe(2); // recorded beside the git write, as mirror mode always does
    expect(result.heldMirrored).toBe(true);

    const read = await store.read();
    expect(read.heldVersion).toBeUndefined(); // read() only redirects under "on"
  });
});

describe("HeldStateConflictError", () => {
  it("names the project and the version it expected", () => {
    const err = new HeldStateConflictError(PROJECT, 1);
    expect(err.project).toBe(PROJECT);
    expect(err.expectedVersion).toBe(1);
  });
});

describe("HeldStateNotMirroredError", () => {
  it("names the owner and repo, and says nothing was read or committed", () => {
    const err = new HeldStateNotMirroredError(OWNER, REPO);
    expect(err.owner).toBe(OWNER);
    expect(err.repo).toBe(REPO);
    expect(err.message).toMatch(/nothing was read or committed/i);
  });
});
