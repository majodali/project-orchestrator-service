/**
 * Fakes for the held state (node P2-N025, C4; P2-N190), the same
 * shape `test/support/view.ts` gives `CommitReader`/`GitWriter`: every
 * retry and ordering decision in src/heldState/ is tested against
 * these, never a real AWS client.
 */

import type {
  HeldStateItem,
  MirrorQueue,
  VersionObjectReader,
  VersionObjectWriter,
  VersionTable,
} from "../../src/heldState/heldStateStore.js";
import { HeldStateConflictError } from "../../src/heldState/heldStateStore.js";
import type { HeldVersionPayload } from "../../src/heldState/heldStateStore.js";
import type { MirrorVisibility } from "../../src/heldState/mirror.js";
import type { CommitComparer } from "../../src/planRegister/commitCompare.js";
import type { FakeRepository } from "./view.js";

/** An in-memory version table: one item per project, conflicts raised
 * only when a test asks for them (`failTakeOnce`). */
export class FakeVersionTable implements VersionTable {
  readonly items = new Map<string, HeldStateItem>();
  /** Project -> number of upcoming `take` calls to refuse with
   * `HeldStateConflictError` before letting one through, proving
   * criterion 11's retry. */
  failTakeOnce = new Map<string, number>();
  /** The same, for `takePending` (this node, P2-N195): proves
   * `StateStore.retryOnConflict` retries a lost `on`-mode
   * compare-and-set exactly as it retries a lost `mirror`-mode one. */
  failTakePendingOnce = new Map<string, number>();
  readonly takeCalls: Array<{ project: string; expected: number }> = [];
  readonly takePendingCalls: Array<{ project: string; expected: number }> = [];

  async read(project: string): Promise<HeldStateItem | null> {
    return this.items.get(project) ?? null;
  }

  async take(
    project: string,
    expected: number,
    next: { version: number; sha: string; key: string },
  ): Promise<void> {
    this.takeCalls.push({ project, expected });
    const remaining = this.failTakeOnce.get(project) ?? 0;
    if (remaining > 0) {
      this.failTakeOnce.set(project, remaining - 1);
      throw new HeldStateConflictError(project, expected);
    }
    const current = this.items.get(project);
    if ((current?.version ?? 0) !== expected) {
      throw new HeldStateConflictError(project, expected);
    }
    this.items.set(project, {
      version: next.version,
      mirroredVersion: next.version,
      lastMirroredSha: next.sha,
      currentKey: next.key,
    });
  }

  async takePending(
    project: string,
    expected: number,
    next: { version: number; key: string },
  ): Promise<void> {
    this.takePendingCalls.push({ project, expected });
    const remaining = this.failTakePendingOnce.get(project) ?? 0;
    if (remaining > 0) {
      this.failTakePendingOnce.set(project, remaining - 1);
      throw new HeldStateConflictError(project, expected);
    }
    const current = this.items.get(project);
    if ((current?.version ?? 0) !== expected) {
      throw new HeldStateConflictError(project, expected);
    }
    this.items.set(project, {
      version: next.version,
      mirroredVersion: current?.mirroredVersion ?? 0,
      lastMirroredSha: current?.lastMirroredSha ?? null,
      currentKey: next.key,
    });
  }

  async markMirrored(
    project: string,
    version: number,
    sha: string,
  ): Promise<void> {
    const current = this.items.get(project);
    if (current && current.mirroredVersion >= version) return;
    this.items.set(project, {
      version: current?.version ?? version,
      mirroredVersion: version,
      lastMirroredSha: sha,
      currentKey: current?.currentKey ?? null,
    });
  }
}

/** An in-memory version object store, keyed the same way the real S3
 * store keys its objects. */
export class FakeVersionObjectStore
  implements VersionObjectWriter, VersionObjectReader
{
  readonly objects = new Map<string, HeldVersionPayload>();

  async putVersion(
    owner: string,
    repo: string,
    version: number,
    body: string,
  ): Promise<void> {
    this.objects.set(
      `${owner}/${repo}/${version}`,
      JSON.parse(body) as HeldVersionPayload,
    );
  }

  async getVersion(
    owner: string,
    repo: string,
    version: number,
  ): Promise<HeldVersionPayload> {
    const payload = this.objects.get(`${owner}/${repo}/${version}`);
    if (!payload) {
      throw new Error(`no held version ${version} for ${owner}/${repo}`);
    }
    return payload;
  }
}

/** An in-memory FIFO-shaped queue: enqueued messages keep arrival
 * order per project, the property a real FIFO queue's
 * `MessageGroupId` guarantees. */
export class FakeMirrorQueue implements MirrorQueue {
  readonly messages: Array<{ owner: string; repo: string; version: number }> =
    [];

  async enqueue(owner: string, repo: string, version: number): Promise<void> {
    this.messages.push({ owner, repo, version });
  }
}

/** Records every visibility extension a test can assert against. */
export class FakeMirrorVisibility implements MirrorVisibility {
  readonly extensions: Array<{ receiptHandle: string; seconds: number }> = [];

  async extend(receiptHandle: string, seconds: number): Promise<void> {
    this.extensions.push({ receiptHandle, seconds });
  }
}

/** The divergence report's "the paths" (criterion 15), read off a
 * `FakeRepository`'s own file snapshots at the two commits rather
 * than a real GitHub compare call: every path whose content differs
 * or that exists on only one side. */
export class FakeCommitComparer implements CommitComparer {
  constructor(private readonly repo: FakeRepository) {}

  async changedPaths(
    _owner: string,
    _repoName: string,
    base: string,
    head: string,
  ): Promise<string[]> {
    const baseFiles = this.repo.files.get(base) ?? new Map<string, string>();
    const headFiles = this.repo.files.get(head) ?? new Map<string, string>();
    const paths = new Set<string>();
    for (const [path, content] of headFiles) {
      if (baseFiles.get(path) !== content) paths.add(path);
    }
    for (const path of baseFiles.keys()) {
      if (!headFiles.has(path)) paths.add(path);
    }
    return [...paths].sort();
  }
}
