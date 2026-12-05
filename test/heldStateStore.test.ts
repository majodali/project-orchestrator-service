import { describe, expect, it } from "vitest";

import { HeldStateStore } from "../src/heldState/heldStateStore.js";
import { HeldStateConflictError } from "../src/heldState/heldStateStore.js";
import {
  FakeMirrorQueue,
  FakeVersionObjectStore,
  FakeVersionTable,
} from "./support/heldState.js";

/**
 * `HeldStateStore.recordMirrored` (node P2-N025, C4; this node,
 * P2-N190, criteria 10, 11, 12, 14 and the `off`/`mirror` readings of
 * 17). `StateStore.write` calls this only after its own git commit
 * already succeeded (src/model/store.ts), so these tests exercise it
 * directly, the way `test/support/heldState.ts`'s fakes let every
 * decision here be tested without a real AWS client.
 */

const OWNER = "majodali";
const REPO = "project-orchestrator";

function payload(sha: string) {
  return {
    state: '{"schema":0}',
    journalPath: "orchestration/journal/2026-12.jsonl",
    journalLine: '{"event":"state-written"}',
    message: "a write",
    sha,
  };
}

describe("HeldStateStore.recordMirrored", () => {
  it("takes version 1 for a project with no item yet, writes its payload, marks the mirror caught up in the same act, and enqueues one message", async () => {
    const table = new FakeVersionTable();
    const objects = new FakeVersionObjectStore();
    const queue = new FakeMirrorQueue();
    const store = new HeldStateStore(table, objects, queue);

    const result = await store.recordMirrored(
      OWNER,
      REPO,
      payload("a".repeat(40)),
    );

    expect(result.version).toBe(1);
    const item = await table.read(`${OWNER}/${REPO}`);
    expect(item).toEqual({
      version: 1,
      mirroredVersion: 1,
      lastMirroredSha: "a".repeat(40),
      currentKey: `state/${OWNER}/${REPO}/1.json`,
    });
    expect(objects.objects.get(`${OWNER}/${REPO}/1`)).toMatchObject({
      version: 1,
      sha: "a".repeat(40),
    });
    expect(queue.messages).toEqual([{ owner: OWNER, repo: REPO, version: 1 }]);
  });

  it("takes the next version in sequence on a second call", async () => {
    const table = new FakeVersionTable();
    const objects = new FakeVersionObjectStore();
    const queue = new FakeMirrorQueue();
    const store = new HeldStateStore(table, objects, queue);

    await store.recordMirrored(OWNER, REPO, payload("a".repeat(40)));
    const second = await store.recordMirrored(
      OWNER,
      REPO,
      payload("b".repeat(40)),
    );

    expect(second.version).toBe(2);
    expect(queue.messages.map((m) => m.version)).toEqual([1, 2]);
  });

  it("criterion 11: retries once against a fresh read when another writer took the version first, and succeeds", async () => {
    const table = new FakeVersionTable();
    const objects = new FakeVersionObjectStore();
    const queue = new FakeMirrorQueue();
    const store = new HeldStateStore(table, objects, queue);

    // Simulate a concurrent writer taking version 1 first.
    table.failTakeOnce.set(`${OWNER}/${REPO}`, 1);

    const result = await store.recordMirrored(
      OWNER,
      REPO,
      payload("a".repeat(40)),
    );

    expect(result.version).toBe(1);
    expect(table.takeCalls).toHaveLength(2);
    expect(table.takeCalls[0]).toEqual({
      project: `${OWNER}/${REPO}`,
      expected: 0,
    });
    expect(table.takeCalls[1]).toEqual({
      project: `${OWNER}/${REPO}`,
      expected: 0,
    });
  });

  it("criterion 11: throws HeldStateConflictError after the retry is exhausted", async () => {
    const table = new FakeVersionTable();
    const objects = new FakeVersionObjectStore();
    const queue = new FakeMirrorQueue();
    const store = new HeldStateStore(table, objects, queue);

    table.failTakeOnce.set(`${OWNER}/${REPO}`, 2);

    await expect(
      store.recordMirrored(OWNER, REPO, payload("a".repeat(40))),
    ).rejects.toThrow(HeldStateConflictError);
    expect(queue.messages).toHaveLength(0);
  });

  it("writes each project's version object at its own numbered key, state/<owner>/<repo>/<version>.json", async () => {
    const table = new FakeVersionTable();
    const objects = new FakeVersionObjectStore();
    const queue = new FakeMirrorQueue();
    const store = new HeldStateStore(table, objects, queue);

    await store.recordMirrored(OWNER, REPO, payload("a".repeat(40)));
    const item = await table.read(`${OWNER}/${REPO}`);
    expect(item!.currentKey).toBe(`state/${OWNER}/${REPO}/1.json`);
  });
});

/**
 * `HeldStateStore.status` (node P2-N025, C4, rule 3; this node,
 * P2-N193, criterion 13): the same item `recordMirrored` and the
 * mirror consumer already read, exposed for `StateStore.write`
 * (src/model/store.ts) to check before an irreversible action and to
 * name on every write's own answer.
 */
describe("HeldStateStore.status", () => {
  it("answers null for a project with no item yet", async () => {
    const table = new FakeVersionTable();
    const store = new HeldStateStore(
      table,
      new FakeVersionObjectStore(),
      new FakeMirrorQueue(),
    );

    expect(await store.status(OWNER, REPO)).toBeNull();
  });

  it("answers the project's version and mirroredVersion once one has been taken", async () => {
    const table = new FakeVersionTable();
    const store = new HeldStateStore(
      table,
      new FakeVersionObjectStore(),
      new FakeMirrorQueue(),
    );
    await store.recordMirrored(OWNER, REPO, payload("a".repeat(40)));

    expect(await store.status(OWNER, REPO)).toEqual({
      version: 1,
      mirroredVersion: 1,
      lastMirroredSha: "a".repeat(40),
      currentKey: `state/${OWNER}/${REPO}/1.json`,
    });
  });

  it("answers a version ahead of mirroredVersion as the fake table was set up to show it (the mirror consumer's own lagging case)", async () => {
    const table = new FakeVersionTable();
    table.items.set(`${OWNER}/${REPO}`, {
      version: 2,
      mirroredVersion: 1,
      lastMirroredSha: "a".repeat(40),
      currentKey: `state/${OWNER}/${REPO}/2.json`,
    });
    const store = new HeldStateStore(
      table,
      new FakeVersionObjectStore(),
      new FakeMirrorQueue(),
    );

    const status = await store.status(OWNER, REPO);
    expect(status!.version).toBe(2);
    expect(status!.mirroredVersion).toBe(1);
  });
});
