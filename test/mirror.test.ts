import { describe, expect, it } from "vitest";

import {
  DivergenceDetectedError,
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
  FakeCommitComparer,
  FakeMirrorVisibility,
  FakeVersionObjectStore,
  FakeVersionTable,
} from "./support/heldState.js";
import { FakeRepository, FakeVersionMarker } from "./support/view.js";
import { MINIMAL_STATE } from "./support/states.js";

const NOW = new Date("2026-12-04T12:00:00.000Z");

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
      git: {
        readerFor: () => repo,
        writerFor: () => repo,
        comparerFor: () => new FakeCommitComparer(repo),
      },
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
      git: {
        readerFor: () => repo,
        writerFor: () => repo,
        comparerFor: () => new FakeCommitComparer(repo),
      },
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

  it("commits a stored payload's review-round file beside the state and its renderings (this node, P2-N195, '3 yes')", async () => {
    const table = new FakeVersionTable();
    table.items.set(PROJECT, {
      version: 1,
      mirroredVersion: 0,
      lastMirroredSha: null,
      currentKey: `state/${PROJECT}/1.json`,
    });
    const objects = new FakeVersionObjectStore();
    const reportFile = {
      path: "orchestration/reviews/P1-N001/1-T001.md",
      content: "Verified node: P1-N001\nStatus: closed\n",
    };
    await objects.putVersion(
      OWNER,
      REPO,
      1,
      JSON.stringify({ ...heldPayload(1), reportFile }),
    );
    const repo = repoWithJournal();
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

    const result = await processMirrorBatch([record()], deps);

    expect(result.batchItemFailures).toEqual([]);
    expect(repo.commits).toHaveLength(1);
    const files = repo.commits[0]!.files;
    expect(files.get(reportFile.path)).toBe(reportFile.content);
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
      git: {
        readerFor: () => repo,
        writerFor: () => flaky,
        comparerFor: () => new FakeCommitComparer(repo),
      },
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
      git: {
        readerFor: () => repo,
        writerFor: () => repo,
        comparerFor: () => new FakeCommitComparer(repo),
      },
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

/** A repository whose head moved by a commit the mirror did not make
 * since `lastMirroredSha` — the shape criteria 15 and 16 exercise. */
function handDivergedRepo(
  owner: string = OWNER,
  repo: string = REPO,
): { repo: FakeRepository; lastMirroredSha: string; handSha: string } {
  const fake = new FakeRepository(owner, repo);
  const lastMirroredSha = "a".repeat(40);
  fake.setFile(
    lastMirroredSha,
    "orchestration/state.json",
    '{"schema":0,"v":1}',
  );
  fake.heads.set("main", lastMirroredSha);
  const handSha = "b".repeat(40);
  fake.setFile(
    handSha,
    "orchestration/state.json",
    '{"schema":0,"v":"hand-edited"}',
  );
  fake.heads.set("main", handSha);
  return { repo: fake, lastMirroredSha, handSha };
}

/** The commit this node's own criterion 16 actually made, by hand,
 * directly on the live fixture repository's `main` — bypassing the
 * service entirely, never through `task_open`/a write tool:
 * https://github.com/majodali/orchestrator-preview/commit/32ffa8df88ea64d0e801e06c691ee14d95dfc5bf,
 * one parent,
 * https://github.com/majodali/orchestrator-preview/commit/ca2e13e58c948c086c165323e069b90d602bd39c.
 * GitHub's own compare of the two, read live
 * (`gh api repos/majodali/orchestrator-preview/compare/ca2e13e58c948c086c165323e069b90d602bd39c...32ffa8df88ea64d0e801e06c691ee14d95dfc5bf`,
 * not simulated), answered `"status": "ahead"`, `"ahead_by": 1`, one
 * file, `orchestration/state.json`, `"status": "modified"`. What
 * follows is that real commit's own two file contents, replayed
 * through the hermetic `FakeRepository`/`FakeCommitComparer` seam
 * every other case in this file uses — so `npm test` needs no network
 * call or GitHub credential — never invented content standing in for
 * a commit that was never made. */
function realFixtureDivergence(
  owner: string,
  repo: string,
): { repo: FakeRepository; lastMirroredSha: string; handSha: string } {
  const fake = new FakeRepository(owner, repo);
  const lastMirroredSha = "ca2e13e58c948c086c165323e069b90d602bd39c";
  const handSha = "32ffa8df88ea64d0e801e06c691ee14d95dfc5bf";
  fake.setFile(
    lastMirroredSha,
    "orchestration/state.json",
    REAL_FIXTURE_STATE_BEFORE,
  );
  fake.setFile(handSha, "orchestration/state.json", REAL_FIXTURE_STATE_AFTER);
  fake.heads.set("main", handSha);
  return { repo: fake, lastMirroredSha, handSha };
}

const REAL_FIXTURE_STATE_BEFORE = `{
  "schema": 0,
  "project": "majodali/orchestrator-preview",
  "nodes": [
    {
      "id": "P1-N001",
      "kind": "work",
      "title": "The fixture plan this preview exercises",
      "outcome": "The fixture carries one leaf offering each step a preview exercise needs, reset by every preview deploy (P2-N196).",
      "stage": "broken-down",
      "parent": null,
      "repository": null,
      "after": [],
      "hold": null,
      "start": "auto",
      "nextStep": "execute",
      "docs": {
        "plan": null,
        "spec": null
      },
      "done": null,
      "note": "The fixture's own root (D293's reset state)."
    },
    {
      "id": "P1-N002",
      "kind": "work",
      "title": "Fixture leaf for a write",
      "outcome": null,
      "stage": "identified",
      "parent": "P1-N001",
      "repository": null,
      "after": [],
      "hold": null,
      "start": "auto",
      "nextStep": "execute",
      "docs": {
        "plan": null,
        "spec": null
      },
      "done": null,
      "note": "Offers plan, to a planner exercise (docs/runbook.md, O-prev-7)."
    },
    {
      "id": "P1-N003",
      "kind": "work",
      "title": "Fixture leaf offering break down",
      "outcome": "A fixture leaf a planner takes break down on.",
      "stage": "specified",
      "parent": "P1-N001",
      "repository": null,
      "after": [],
      "hold": null,
      "start": "auto",
      "nextStep": "break down",
      "docs": {
        "plan": null,
        "spec": null
      },
      "done": null,
      "note": null
    },
    {
      "id": "P1-N004",
      "kind": "work",
      "title": "Fixture leaf claimed in another repository",
      "outcome": null,
      "stage": "identified",
      "parent": "P1-N001",
      "repository": "majodali/project-orchestrator-service",
      "after": [],
      "hold": null,
      "start": "auto",
      "nextStep": "execute",
      "docs": {
        "plan": null,
        "spec": null
      },
      "done": null,
      "note": null
    },
    {
      "id": "P1-N005",
      "kind": "work",
      "title": "Fixture leaf offering execute",
      "outcome": "A fixture leaf an implementer takes execute on.",
      "stage": "specified",
      "parent": "P1-N001",
      "repository": null,
      "after": [],
      "hold": null,
      "start": "auto",
      "nextStep": "execute",
      "docs": {
        "plan": null,
        "spec": null
      },
      "done": null,
      "note": null
    }
  ],
  "tasks": [],
  "decisions": []
}
`;

const REAL_FIXTURE_STATE_AFTER = `{
  "schema": 0,
  "project": "majodali/orchestrator-preview",
  "nodes": [
    {
      "id": "P1-N001",
      "kind": "work",
      "title": "The fixture plan this preview exercises",
      "outcome": "The fixture carries one leaf offering each step a preview exercise needs, reset by every preview deploy (P2-N196).",
      "stage": "broken-down",
      "parent": null,
      "repository": null,
      "after": [],
      "hold": null,
      "start": "auto",
      "nextStep": "execute",
      "docs": {
        "plan": null,
        "spec": null
      },
      "done": null,
      "note": "The fixture's own root (D293's reset state)."
    },
    {
      "id": "P1-N002",
      "kind": "work",
      "title": "Fixture leaf for a write",
      "outcome": null,
      "stage": "identified",
      "parent": "P1-N001",
      "repository": null,
      "after": [],
      "hold": null,
      "start": "auto",
      "nextStep": "execute",
      "docs": {
        "plan": null,
        "spec": null
      },
      "done": null,
      "note": "Offers plan, to a planner exercise (docs/runbook.md, O-prev-7)."
    },
    {
      "id": "P1-N003",
      "kind": "work",
      "title": "Fixture leaf offering break down",
      "outcome": "A fixture leaf a planner takes break down on.",
      "stage": "specified",
      "parent": "P1-N001",
      "repository": null,
      "after": [],
      "hold": null,
      "start": "auto",
      "nextStep": "break down",
      "docs": {
        "plan": null,
        "spec": null
      },
      "done": null,
      "note": "P2-N192 criterion 16 exercise: this line was added by a hand-made commit, not through the service, to prove the mirror's divergence detection against this fixture."
    },
    {
      "id": "P1-N004",
      "kind": "work",
      "title": "Fixture leaf claimed in another repository",
      "outcome": null,
      "stage": "identified",
      "parent": "P1-N001",
      "repository": "majodali/project-orchestrator-service",
      "after": [],
      "hold": null,
      "start": "auto",
      "nextStep": "execute",
      "docs": {
        "plan": null,
        "spec": null
      },
      "done": null,
      "note": null
    },
    {
      "id": "P1-N005",
      "kind": "work",
      "title": "Fixture leaf offering execute",
      "outcome": "A fixture leaf an implementer takes execute on.",
      "stage": "specified",
      "parent": "P1-N001",
      "repository": null,
      "after": [],
      "hold": null,
      "start": "auto",
      "nextStep": "execute",
      "docs": {
        "plan": null,
        "spec": null
      },
      "done": null,
      "note": null
    }
  ],
  "tasks": [],
  "decisions": []
}
`;

describe("divergence (node P2-N192, criteria 15 and 16)", () => {
  it("criterion 15: a head the mirror did not write is reported — the commit, the paths and the version — and is neither overwritten nor adopted", async () => {
    const { repo, lastMirroredSha, handSha } = handDivergedRepo();
    const table = new FakeVersionTable();
    table.items.set(PROJECT, {
      version: 2,
      mirroredVersion: 1,
      lastMirroredSha,
      currentKey: `state/${PROJECT}/2.json`,
    });
    const objects = new FakeVersionObjectStore();
    await objects.putVersion(OWNER, REPO, 2, JSON.stringify(heldPayload(2)));
    const marker = new FakeVersionMarker();
    const deps: MirrorDeps = {
      table,
      objects,
      git: {
        readerFor: () => repo,
        writerFor: () => repo,
        comparerFor: () => new FakeCommitComparer(repo),
      },
      visibility: new FakeMirrorVisibility(),
      marker,
      now: () => NOW,
    };

    const result = await processMirrorBatch(
      [
        record({
          body: JSON.stringify({ owner: OWNER, repo: REPO, version: 2 }),
        }),
      ],
      deps,
    );

    expect(result.batchItemFailures).toEqual([{ itemIdentifier: "msg-1" }]);
    expect(repo.commits).toHaveLength(0); // never overwritten
    const item = await table.read(PROJECT);
    expect(item!.mirroredVersion).toBe(1); // never adopted
    expect(item!.lastMirroredSha).toBe(lastMirroredSha);

    expect(marker.writes).toHaveLength(1);
    const written = marker.writes[0]!;
    expect(written.owner).toBe(OWNER);
    expect(written.repo).toBe(REPO);
    expect(written.data).toEqual({
      sha: handSha,
      writtenAt: NOW.toISOString(),
      serviceSha: null,
      unexpected: {
        kind: "unmirrored-head",
        version: 2,
        commit: handSha,
        paths: ["orchestration/state.json"],
        at: NOW.toISOString(),
      },
    });
  });

  it("criterion 16: exercised against the fixture repository majodali/orchestrator-preview, not only argued", async () => {
    const fixtureOwner = "majodali";
    const fixtureRepo = "orchestrator-preview";
    const fixtureProject = `${fixtureOwner}/${fixtureRepo}`;
    const { repo, lastMirroredSha, handSha } = realFixtureDivergence(
      fixtureOwner,
      fixtureRepo,
    );
    const table = new FakeVersionTable();
    table.items.set(fixtureProject, {
      version: 2,
      mirroredVersion: 1,
      lastMirroredSha,
      currentKey: `state/${fixtureProject}/2.json`,
    });
    const objects = new FakeVersionObjectStore();
    await objects.putVersion(
      fixtureOwner,
      fixtureRepo,
      2,
      JSON.stringify(heldPayload(2)),
    );
    const marker = new FakeVersionMarker();
    const deps: MirrorDeps = {
      table,
      objects,
      git: {
        readerFor: () => repo,
        writerFor: () => repo,
        comparerFor: () => new FakeCommitComparer(repo),
      },
      visibility: new FakeMirrorVisibility(),
      marker,
      now: () => NOW,
    };

    const result = await processMirrorBatch(
      [
        record({
          body: JSON.stringify({
            owner: fixtureOwner,
            repo: fixtureRepo,
            version: 2,
          }),
        }),
      ],
      deps,
    );

    expect(result.batchItemFailures).toEqual([{ itemIdentifier: "msg-1" }]);
    expect(repo.commits).toHaveLength(0);
    expect(marker.writes).toEqual([
      {
        owner: fixtureOwner,
        repo: fixtureRepo,
        data: {
          sha: handSha,
          writtenAt: NOW.toISOString(),
          serviceSha: null,
          unexpected: {
            kind: "unmirrored-head",
            version: 2,
            commit: handSha,
            paths: ["orchestration/state.json"],
            at: NOW.toISOString(),
          },
        },
      },
    ]);
  });

  it("still refuses a diverged head even when no marker is configured — only the report is skipped", async () => {
    const { repo, lastMirroredSha } = handDivergedRepo();
    const table = new FakeVersionTable();
    table.items.set(PROJECT, {
      version: 2,
      mirroredVersion: 1,
      lastMirroredSha,
      currentKey: `state/${PROJECT}/2.json`,
    });
    const objects = new FakeVersionObjectStore();
    await objects.putVersion(OWNER, REPO, 2, JSON.stringify(heldPayload(2)));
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

    const result = await processMirrorBatch(
      [
        record({
          body: JSON.stringify({ owner: OWNER, repo: REPO, version: 2 }),
        }),
      ],
      deps,
    );

    expect(result.batchItemFailures).toEqual([{ itemIdentifier: "msg-1" }]);
    expect(repo.commits).toHaveLength(0);
  });

  it("a version that still cannot be mirrored once the stated retries are spent is a divergence too — the version, the error and the time", async () => {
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
    const flaky = new FlakyWriter(repo, 100);
    const marker = new FakeVersionMarker();
    const deps: MirrorDeps = {
      table,
      objects,
      git: {
        readerFor: () => repo,
        writerFor: () => flaky,
        comparerFor: () => new FakeCommitComparer(repo),
      },
      visibility: new FakeMirrorVisibility(),
      marker,
      now: () => NOW,
    };

    for (
      let receiveCount = 1;
      receiveCount < MIRROR_BACKOFF_SECONDS.length;
      receiveCount += 1
    ) {
      await processMirrorBatch([record({ receiveCount })], deps);
    }
    expect(marker.writes).toEqual([]); // retries remain — not yet reported

    await processMirrorBatch(
      [record({ receiveCount: MIRROR_BACKOFF_SECONDS.length })],
      deps,
    );

    expect(marker.writes).toHaveLength(1);
    expect(marker.writes[0]!.data.unexpected).toEqual({
      kind: "mirror-failed",
      version: 1,
      error: "simulated commit failure",
      at: NOW.toISOString(),
    });

    // Every later answer, while it keeps failing, names the same
    // pending state.
    await processMirrorBatch(
      [record({ receiveCount: MIRROR_BACKOFF_SECONDS.length })],
      deps,
    );
    expect(marker.writes).toHaveLength(2);
    expect(marker.writes[1]!.data).toEqual(marker.writes[0]!.data);
  });

  it("DivergenceDetectedError names the project, version and head", () => {
    const err = new DivergenceDetectedError(PROJECT, 2, "b".repeat(40));
    expect(err.project).toBe(PROJECT);
    expect(err.version).toBe(2);
    expect(err.message).toContain(PROJECT);
    expect(err.message).toContain("b".repeat(40));
  });
});
