/**
 * The held state's version authority and its writer (node P2-N025,
 * C4; this node, P2-N190, carries criteria 10, 11, 12, 14 and the
 * `off`/`mirror` readings of 17). `StateStore.write` (src/model/store.ts)
 * already validates with `checkState` and commits to git unchanged
 * (criterion 10) before any of this runs; under `HELD_STATE=mirror`
 * it then calls `HeldStateWriter.recordMirrored` with the commit it
 * just made, beside that git write, never in place of it.
 *
 * `VersionTable` is the DynamoDB item's shape, kept behind an
 * interface — the same seam `CommitReader`/`GitWriter`
 * (src/planRegister/) give the rest of the service — so the retry
 * and ordering logic here is tested against a fake table, never a
 * real AWS client (test/support/heldState.ts; the thin adapter is
 * src/heldState/dynamoVersionTable.ts).
 */

export interface HeldStateItem {
  /** The last version taken for this project. 0 when no item exists
   * yet. */
  version: number;
  /** The last version the record (git) is known to carry. */
  mirroredVersion: number;
  lastMirroredSha: string | null;
  /** The S3 key of `version`'s own payload. */
  currentKey: string | null;
}

/** The record has moved past the version this call expected — another
 * writer took it first. The same shape `GitConflictError` gives
 * `StateStore.write` today (criterion 11): read again and retry. */
export class HeldStateConflictError extends Error {
  readonly project: string;
  readonly expectedVersion: number;

  constructor(project: string, expectedVersion: number) {
    super(
      `${project}'s held version moved past ${expectedVersion} since it was read`,
    );
    this.name = "HeldStateConflictError";
    this.project = project;
    this.expectedVersion = expectedVersion;
  }
}

/** The project's last taken version has not reached the record yet:
 * nothing irreversible may act on it, and no answer may cite its
 * commit, until the mirror lands (node P2-N025, C4, rule 3, "nothing
 * irreversible against an unmirrored version"; this node, P2-N193,
 * criterion 13). `StateStore.write` (src/model/store.ts) throws this
 * before anything runs — the trial, a `step` such as a merge or
 * opening a pull request, and the commit itself — rather than let an
 * answer name a version the record has not caught up with. Not a
 * conflict: retrying the same call will not help; the caller waits
 * for the mirror and tries again. */
export class HeldStatePendingError extends Error {
  readonly owner: string;
  readonly repo: string;
  readonly version: number;
  readonly mirroredVersion: number;

  constructor(
    owner: string,
    repo: string,
    version: number,
    mirroredVersion: number,
  ) {
    super(
      `${owner}/${repo}'s held version ${version} is pending its mirror; ` +
        `the record is at ${mirroredVersion}. Nothing was committed, merged ` +
        `or opened; wait for the mirror and try again.`,
    );
    this.name = "HeldStatePendingError";
    this.owner = owner;
    this.repo = repo;
    this.version = version;
    this.mirroredVersion = mirroredVersion;
  }
}

/** Read access to a project's held-state item, apart from
 * `HeldStateWriter`'s own `recordMirrored` (node P2-N025, C4, rule 3;
 * this node, P2-N193, criterion 13): optional so a minimal test
 * double exercising only `recordMirrored` still satisfies the wider
 * shape `StateStore` accepts (src/model/store.ts). Production's
 * `HeldStateStore` below implements both. */
export interface HeldStateStatusReader {
  status(owner: string, repo: string): Promise<HeldStateItem | null>;
}

export interface VersionTable {
  /** The project's item, or `null` when none exists yet (version 0). */
  read(project: string): Promise<HeldStateItem | null>;
  /**
   * Takes `next.version` for `project` by compare-and-set against
   * `expected` (0 meaning no item exists yet), and — because the
   * caller has already committed `next.sha` to git itself, under
   * `HELD_STATE=mirror` (P2-N190) — marks the mirror caught up to it
   * in the same act: `version`, `mirroredVersion`, `lastMirroredSha`
   * and `currentKey` all move together. Throws `HeldStateConflictError`
   * when another writer took the version first.
   */
  take(
    project: string,
    expected: number,
    next: { version: number; sha: string; key: string },
  ): Promise<void>;
  /**
   * Advances `mirroredVersion` and `lastMirroredSha` to `version` and
   * `sha`, used only by the mirror consumer (src/heldState/mirror.ts)
   * when it finds the record genuinely behind and commits itself.
   * A no-op, never an error, when another delivery already caught
   * the item up to `version` or beyond.
   */
  markMirrored(project: string, version: number, sha: string): Promise<void>;
}

/** The version's own payload — everything the mirror consumer needs
 * to reproduce the same commit `StateStore.write` made, without
 * reading git first: the new state file's content, the journal line
 * and the file it belongs to, and the commit message. Stored at
 * `state/<owner>/<repo>/<version>.json` (src/heldState/versionObjects.ts). */
export interface HeldVersionPayloadInput {
  state: string;
  journalPath: string;
  journalLine: string;
  message: string;
  /** The commit `state` and `journalLine` already landed in, made by
   * `StateStore.write`'s own git call before this runs. */
  sha: string;
}

export interface HeldVersionPayload extends HeldVersionPayloadInput {
  version: number;
}

export interface VersionObjectWriter {
  putVersion(
    owner: string,
    repo: string,
    version: number,
    body: string,
  ): Promise<void>;
}

export interface VersionObjectReader {
  getVersion(
    owner: string,
    repo: string,
    version: number,
  ): Promise<HeldVersionPayload>;
}

export interface MirrorQueue {
  /** One FIFO message per accepted version, grouped by project so the
   * mirror consumer never processes two versions of the same project
   * out of order. */
  enqueue(owner: string, repo: string, version: number): Promise<void>;
}

export interface HeldStateWriter {
  recordMirrored(
    owner: string,
    repo: string,
    payload: HeldVersionPayloadInput,
  ): Promise<{ version: number }>;
}

function versionKey(owner: string, repo: string, version: number): string {
  return `state/${owner}/${repo}/${version}.json`;
}

/**
 * The business logic behind `HeldStateWriter`: read the project's
 * current version, write the next version's payload to S3, take it in
 * the version table, and enqueue the mirror message — retried once
 * against a fresh read on a conflict (criterion 11), the same shape
 * `StateStore.write`'s own `GitConflictError` retry gives today.
 */
export class HeldStateStore implements HeldStateWriter, HeldStateStatusReader {
  constructor(
    private readonly table: VersionTable,
    private readonly objects: VersionObjectWriter,
    private readonly queue: MirrorQueue,
  ) {}

  /** The project's held-state item — the version last taken and the
   * version the record carries — or `null` when none has ever been
   * taken (never pending; `HeldStateStatusReader`, criterion 13). */
  async status(owner: string, repo: string): Promise<HeldStateItem | null> {
    return this.table.read(`${owner}/${repo}`);
  }

  async recordMirrored(
    owner: string,
    repo: string,
    payload: HeldVersionPayloadInput,
  ): Promise<{ version: number }> {
    const project = `${owner}/${repo}`;
    let lastConflict: HeldStateConflictError | null = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const item = await this.table.read(project);
      const expected = item?.version ?? 0;
      const version = expected + 1;
      const key = versionKey(owner, repo, version);
      await this.objects.putVersion(
        owner,
        repo,
        version,
        JSON.stringify({ version, ...payload }),
      );
      try {
        await this.table.take(project, expected, {
          version,
          sha: payload.sha,
          key,
        });
      } catch (err) {
        if (err instanceof HeldStateConflictError) {
          lastConflict = err;
          continue;
        }
        throw err;
      }
      await this.queue.enqueue(owner, repo, version);
      return { version };
    }
    throw lastConflict!;
  }
}
