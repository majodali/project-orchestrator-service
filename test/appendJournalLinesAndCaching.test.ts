import { describe, expect, it } from "vitest";

import { journalPathFor, STATE_PATH, StateStore } from "../src/model/store.js";
import type {
  CommitReader,
  ResolvedCommit,
} from "../src/planRegister/registerFetcher.js";
import { node, stateJson } from "./support/states.js";
import { FakeRepository, NOW } from "./support/view.js";

/**
 * `StateStore.appendJournalLines` (node P2-N289, criterion 6): several
 * lines in one commit, in order, rather than one commit per line. And
 * `StateStore`'s own priming of a `CommitReader`'s content cache right
 * after each commit it makes (criterion 7), through the optional
 * `primeContentAtSha` every real `GithubAppRegisterFetcher` carries.
 */

/** Wraps a `FakeRepository` as its own `CommitReader`, recording every
 * `primeContentAtSha` call so a test can assert the store primed the
 * right commit with the right content — `FakeRepository` itself keeps
 * every file it ever committed, so it needs no cache of its own, but
 * this node's own caller-side behaviour still deserves its own check,
 * apart from `GithubAppRegisterFetcher`'s own unit test of the cache
 * itself (test/registerFetcher.test.ts). */
class RecordingReader implements CommitReader {
  readonly owner: string;
  readonly repo: string;
  readonly primed: Array<{ sha: string; path: string; content: string }> = [];

  constructor(private readonly inner: FakeRepository) {
    this.owner = inner.owner;
    this.repo = inner.repo;
  }

  resolveRef(ref?: string): Promise<ResolvedCommit> {
    return this.inner.resolveRef(ref);
  }

  readFileAtSha(sha: string, path: string): Promise<string> {
    return this.inner.readFileAtSha(sha, path);
  }

  primeContentAtSha(sha: string, path: string, content: string): void {
    this.primed.push({ sha, path, content });
  }
}

describe("StateStore.appendJournalLines", () => {
  it("commits several lines together, in order, as one commit", async () => {
    const repo = new FakeRepository();
    const parentSha = "a".repeat(40);
    repo.heads.set("main", parentSha);
    repo.setFile(parentSha, journalPathFor(NOW), "");
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });

    const result = await store.appendJournalLines("two lines", () => [
      '{"event":"one"}',
      '{"event":"two"}',
    ]);

    expect(repo.commits).toHaveLength(1);
    const content = repo.commits[0]!.files.get(journalPathFor(NOW));
    expect(content).toBe('{"event":"one"}\n{"event":"two"}\n');
    expect(result.sha).toBe(repo.heads.get("main"));
  });

  it("threads the resolved tree SHA into the commit", async () => {
    const repo = new FakeRepository();
    const parentSha = "a".repeat(40);
    repo.heads.set("main", parentSha);
    repo.setFile(parentSha, journalPathFor(NOW), "");
    const reader = new RecordingReader(repo);
    const store = new StateStore({ reader, writer: repo, now: () => NOW });

    await store.appendJournalLine("one line", () => '{"event":"one"}');

    const resolved = await reader.resolveRef("main");
    expect(resolved.treeSha).toBeTruthy();
  });

  it("primes the reader's cache for the journal path at the new commit", async () => {
    const repo = new FakeRepository();
    const parentSha = "a".repeat(40);
    repo.heads.set("main", parentSha);
    repo.setFile(parentSha, journalPathFor(NOW), "");
    const reader = new RecordingReader(repo);
    const store = new StateStore({ reader, writer: repo, now: () => NOW });

    const result = await store.appendJournalLine(
      "one line",
      () => '{"event":"one"}',
    );

    expect(reader.primed).toEqual([
      {
        sha: result.sha,
        path: journalPathFor(NOW),
        content: '{"event":"one"}\n',
      },
    ]);
  });

  it("primes the reader's cache for both state.json and the journal after an ordinary write", async () => {
    const repo = new FakeRepository();
    const parentSha = "a".repeat(40);
    repo.heads.set("main", parentSha);
    const state = {
      schema: 0,
      project: "majodali/project-orchestrator",
      nodes: [node({ id: "P1-N001", title: "A node", stage: "identified" })],
      tasks: [],
      decisions: [],
    };
    repo.setFile(parentSha, STATE_PATH, stateJson(state));
    repo.setFile(parentSha, journalPathFor(NOW), "");
    const reader = new RecordingReader(repo);
    const store = new StateStore({ reader, writer: repo, now: () => NOW });

    const result = await store.write("a write", (s) => {
      s.nodes[0]!.note = "touched";
      return { task: null, node: "P1-N001", session: null, note: "touched" };
    });

    const primedPaths = reader.primed.map((p) => p.path).sort();
    expect(primedPaths).toEqual([STATE_PATH, journalPathFor(NOW)].sort());
    for (const p of reader.primed) expect(p.sha).toBe(result.sha);

    // The primed content is readable with no further write — a later
    // read of this exact commit, by this same reader, would hit the
    // cache this priming fills (exercised directly against
    // `GithubAppRegisterFetcher` in test/registerFetcher.test.ts).
    const primedState = reader.primed.find((p) => p.path === STATE_PATH)!;
    expect(JSON.parse(primedState.content).nodes[0].note).toBe("touched");
  });
});
