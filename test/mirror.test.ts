import { describe, expect, it } from "vitest";

import {
  MIRROR_BACKOFF_SECONDS,
  backoffSecondsFor,
  processMirrorBatch,
} from "../src/heldState/mirror.js";
import type { MirrorDeps, MirrorRecord } from "../src/heldState/mirror.js";
import type {
  CommitRequest,
  CommitResult,
  GitWriter,
} from "../src/planRegister/gitWriter.js";
import {
  FakeMirrorVisibility,
  FakeVersionObjectStore,
  FakeVersionTable,
} from "./support/heldState.js";
import { FakeRepository } from "./support/view.js";
import { MINIMAL_STATE } from "./support/states.js";

/**
 * The mirror consumer (node P2-N025, C4; this node, P2-N190, carries
 * criterion 12 and, with `HeldStateStore`'s own tests, criterion 14).
 */

const OWNER = "majodali";
const REPO = "project-orchestrator";
const PROJECT = `${OWNER}/${REPO}`;

function heldPayload(version: number) {
  return {
    version,
    state: MINIMAL_STATE,
    journalPath: "orchestration/journal/2026-12.jsonl",
    journalLine: `{"event":"state-written","note":"v${version}"}`,
    message: `write version ${version}`,
    sha: "z".repeat(40),
  };
}

function record(overrides: Partial<MirrorRecord> = {}): MirrorRecord {
  return {
    messageId: "msg-1",
    receiptHandle: "receipt-1",
    body: JSON.stringify({ owner: OWNER, repo: REPO, version: 1 }),
    receiveCount: 1,
    ...overrides,
  };
}

/** Throws a plain error on its first `failures` calls to
 * `commitFiles`, then delegates to `inner` — proves the consumer's
 * own retry/backoff path (criterion 12) without a real AWS failure. */
class FlakyWriter implements GitWriter {
  constructor(
    private readonly inner: GitWriter,
    private failures: number,
  ) {}

  async commitFiles(request: CommitRequest): Promise<CommitResult> {
    if (this.failures > 0) {
      this.failures -= 1;
      throw new Error("simulated commit failure");
    }
    return this.inner.commitFiles(request);
  }
}

function repoWithJournal(): FakeRepository {
  const repo = new FakeRepository(OWNER, REPO);
  repo.heads.set("main", "a".repeat(40));
  repo.setFile("a".repeat(40), "orchestration/state.json", '{"schema":0}');
  return repo;
}

describe("backoffSecondsFor", () => {
  it("gives the specification's own five figures by receive count", () => {
    expect(backoffSecondsFor(1)).toBe(30);
    expect(backoffSecondsFor(2)).toBe(60);
    expect(backoffSecondsFor(3)).toBe(120);
    expect(backoffSecondsFor(4)).toBe(300);
    expect(backoffSecondsFor(5)).toBe(600);
  });

  it("holds at the last figure past the fifth receive, and at the first before the first", () => {
    expect(backoffSecondsFor(6)).toBe(600);
    expect(backoffSecondsFor(0)).toBe(30);
  });

  it("matches the queue's own redrive policy length (template.yaml, maxReceiveCount: 5)", () => {
    expect(MIRROR_BACKOFF_SECONDS).toHaveLength(5);
  });
});

describe("processMirrorBatch", () => {
  it("commits nothing a second time when the record is already caught up to the message's version", async () => {
    const table = new FakeVersionTable();
    table.items.set(PROJECT, {
      version: 1,
      mirroredVersion: 1,
      lastMirroredSha: "a".repeat(40),
      currentKey: `state/${PROJECT}/1.json`,
    });
    const repo = repoWithJournal();
    const deps: MirrorDeps = {
      table,
      objects: new FakeVersionObjectStore(),
      git: { readerFor: () => repo, writerFor: () => repo },
      visibility: new FakeMirrorVisibility(),
    };

    const result = await processMirrorBatch([record()], deps);

    expect(result.batchItemFailures).toEqual([]);
    expect(repo.commits).toHaveLength(0);
  });

  it("commits the stored payload — state, three renderings and the journal line, one commit (criterion 14) — when the record is genuinely behind, then advances mirroredVersion", async () => {
    const table = new FakeVersionTable();
    // version taken, but never mirrored — the lagging case this
    // consumer exists for.
    table.items.set(PROJECT, {
      version: 1,
      mirroredVersion: 0,
      lastMirroredSha: null,
      currentKey: `state/${PROJECT}/1.json`,
    });
    const objects = new FakeVersionObjectStore();
    await objects.putVersion(OWNER, REPO, 1, JSON.stringify(heldPayload(1)));
    const repo = repoWithJournal();
    const deps: MirrorDeps = {
      table,
      objects,
      git: { readerFor: () => repo, writerFor: () => repo },
      visibility: new FakeMirrorVisibility(),
    };

    const result = await processMirrorBatch([record()], deps);

    expect(result.batchItemFailures).toEqual([]);
    expect(repo.commits).toHaveLength(1);
    const files = repo.commits[0]!.files;
    expect([...files.keys()].sort()).toEqual(
      [
        "orchestration/state.json",
        "docs/plan-register.md",
        "docs/plan.md",
        "docs/backlog.md",
        "orchestration/journal/2026-12.jsonl",
      ].sort(),
    );
    expect(files.get("orchestration/journal/2026-12.jsonl")).toBe(
      heldPayload(1).journalLine + "\n",
    );
    const item = await table.read(PROJECT);
    expect(item!.mirroredVersion).toBe(1);
    expect(item!.lastMirroredSha).toBe(repo.commits[0]!.sha);
  });

  it("criterion 12: a commit whose first attempts fail is retried with the explicit backoff, and eventually succeeds", async () => {
    const table = new FakeVersionTable();
    table.items.set(PROJECT, {
      version: 1,
      mirroredVersion: 0,
      lastMirroredSha: null,
      currentKey: `state/${PROJECT}/1.json`,
    });
    const objects = new FakeVersionObjectStore();
    await objects.putVersion(OWNER, REPO, 1, JSON.stringify(heldPayload(1)));
    const repo = repoWithJournal();
    const flaky = new FlakyWriter(repo, 2);
    const visibility = new FakeMirrorVisibility();
    const deps: MirrorDeps = {
      table,
      objects,
      git: { readerFor: () => repo, writerFor: () => flaky },
      visibility,
    };

    // Delivery 1 (receiveCount 1): fails, backs off 30s.
    const first = await processMirrorBatch([record({ receiveCount: 1 })], deps);
    expect(first.batchItemFailures).toEqual([{ itemIdentifier: "msg-1" }]);
    expect(visibility.extensions).toEqual([
      { receiptHandle: "receipt-1", seconds: 30 },
    ]);
    expect(repo.commits).toHaveLength(0);

    // Delivery 2 (receiveCount 2): fails again, backs off 60s.
    const second = await processMirrorBatch(
      [record({ receiveCount: 2 })],
      deps,
    );
    expect(second.batchItemFailures).toEqual([{ itemIdentifier: "msg-1" }]);
    expect(visibility.extensions).toEqual([
      { receiptHandle: "receipt-1", seconds: 30 },
      { receiptHandle: "receipt-1", seconds: 60 },
    ]);
    expect(repo.commits).toHaveLength(0);

    // Delivery 3 (receiveCount 3): the writer stops failing — commits.
    const third = await processMirrorBatch([record({ receiveCount: 3 })], deps);
    expect(third.batchItemFailures).toEqual([]);
    expect(repo.commits).toHaveLength(1);
    const item = await table.read(PROJECT);
    expect(item!.mirroredVersion).toBe(1);
  });

  it("one record's failure is reported on its own, never failing a batch-mate that succeeded", async () => {
    const table = new FakeVersionTable();
    table.items.set(PROJECT, {
      version: 2,
      mirroredVersion: 0,
      lastMirroredSha: null,
      currentKey: `state/${PROJECT}/2.json`,
    });
    const objects = new FakeVersionObjectStore();
    await objects.putVersion(OWNER, REPO, 1, JSON.stringify(heldPayload(1)));
    // No version 2 payload stored — this record fails to read it.
    const repo = repoWithJournal();
    const visibility = new FakeMirrorVisibility();
    const deps: MirrorDeps = {
      table,
      objects,
      git: { readerFor: () => repo, writerFor: () => repo },
      visibility,
    };

    const result = await processMirrorBatch(
      [
        record({
          messageId: "ok",
          receiptHandle: "ok-receipt",
          body: JSON.stringify({ owner: OWNER, repo: REPO, version: 1 }),
        }),
        record({
          messageId: "missing",
          receiptHandle: "missing-receipt",
          body: JSON.stringify({ owner: OWNER, repo: REPO, version: 2 }),
        }),
      ],
      deps,
    );

    expect(result.batchItemFailures).toEqual([{ itemIdentifier: "missing" }]);
    expect(repo.commits).toHaveLength(1);
  });
});
