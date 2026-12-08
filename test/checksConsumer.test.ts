import { afterEach, describe, expect, it, vi } from "vitest";

import {
  isChecksMessageBody,
  parseChecksMessage,
  processChecksBatch,
  type ChecksRecord,
} from "../src/checks/consumer.js";
import { checksDeferredLine } from "../src/model/deferredChecks.js";
import { journalPathFor, StateStore, STATE_PATH } from "../src/model/store.js";
import type { PostCommitChecksDeps } from "../src/model/postCommitChecks.js";
import { node, stateJson } from "./support/states.js";
import { FakeRepository, NOW } from "./support/view.js";

/**
 * The checks queue's receive side (node P2-N276, criteria 4-7, 9 and
 * 16): a checks run resumes the backlog before its own sha, defers
 * cleanly out of budget, reports the fifth receive's exhaustion, and
 * wraps itself in a request scope.
 */

const PROJECT = { owner: "majodali", repo: "project-orchestrator" };

function baseState() {
  return {
    schema: 0,
    project: "majodali/project-orchestrator",
    nodes: [node({ id: "P1-N001", title: "A node", stage: "executing" })],
    tasks: [],
    decisions: [],
  };
}

function repoWith(journalText = ""): { repo: FakeRepository; sha: string } {
  const repo = new FakeRepository(PROJECT.owner, PROJECT.repo);
  const sha = "a".repeat(40);
  repo.heads.set("main", sha);
  repo.setFile(sha, STATE_PATH, stateJson(baseState()));
  repo.setFile(sha, journalPathFor(NOW), journalText);
  return { repo, sha };
}

function depsForOver(
  repo: FakeRepository,
  getRemainingTimeMsOverride?: () => number,
): ChecksRunDepsFor {
  return (project, getRemainingTimeMs) => {
    const effective = getRemainingTimeMsOverride ?? getRemainingTimeMs;
    return {
      store: () =>
        new StateStore({
          reader: repo,
          writer: repo,
          now: () => NOW,
          getRemainingTimeMs: effective,
        }),
      now: () => NOW,
      fireRuntime: () => undefined,
      watchRuntime: () => undefined,
      triagerRuntime: () => undefined,
      checkPullRequestWatches: async () => {},
      getRemainingTimeMs: effective,
    };
  };
}

type ChecksRunDepsFor = (
  project: { owner: string; repo: string },
  getRemainingTimeMs: () => number,
) => Omit<PostCommitChecksDeps, "marginMs">;

function checksRecord(
  overrides: Partial<{
    sha: string;
    parentSha: string;
    receiveCount: number;
    body: Record<string, unknown>;
  }> = {},
): ChecksRecord {
  const body = {
    kind: "checks",
    owner: PROJECT.owner,
    repo: PROJECT.repo,
    sha: overrides.sha ?? "b".repeat(40),
    parentSha: overrides.parentSha ?? "a".repeat(40),
    session: null,
    ...overrides.body,
  };
  return {
    messageId: "msg-1",
    body: JSON.stringify(body),
    receiveCount: overrides.receiveCount ?? 1,
  };
}

function deferredLinesOf(repo: FakeRepository): Array<Record<string, unknown>> {
  const lines: Array<Record<string, unknown>> = [];
  for (const commit of repo.commits) {
    for (const [path, content] of commit.files) {
      if (!path.startsWith("orchestration/journal/")) continue;
      for (const raw of content.trim().split("\n")) {
        if (raw === "") continue;
        lines.push(JSON.parse(raw) as Record<string, unknown>);
      }
    }
  }
  return lines;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("parseChecksMessage and isChecksMessageBody", () => {
  it("parses a well-formed checks message", () => {
    const parsed = parseChecksMessage(
      JSON.stringify({
        kind: "checks",
        owner: "majodali",
        repo: "project-orchestrator",
        sha: "b".repeat(40),
        parentSha: "a".repeat(40),
        session: "s1",
      }),
    );
    expect(parsed).toEqual({
      owner: "majodali",
      repo: "project-orchestrator",
      sha: "b".repeat(40),
      parentSha: "a".repeat(40),
      session: "s1",
    });
  });

  it("answers null when sha or parentSha is missing — a retry cannot fix it", () => {
    expect(
      parseChecksMessage(
        JSON.stringify({ kind: "checks", owner: "a", repo: "b" }),
      ),
    ).toBeNull();
    expect(parseChecksMessage("not json")).toBeNull();
  });

  it("recognizes a checks body by its kind, never more than that", () => {
    expect(isChecksMessageBody(JSON.stringify({ kind: "checks" }))).toBe(true);
    expect(
      isChecksMessageBody(
        JSON.stringify({ owner: "a", repo: "b", version: 1 }),
      ),
    ).toBe(false);
    expect(isChecksMessageBody("not json")).toBe(false);
  });
});

describe("a checks run resumes the backlog before its own sha (criterion 5)", () => {
  it("appends a checks-resumed line for the pending entry, then runs all four for its own sha", async () => {
    const olderSha = "c".repeat(40);
    const olderParent = "d".repeat(40);
    const deferredLine = checksDeferredLine({
      ts: "2026-12-07T00:00:00Z",
      sha: olderSha,
      parentSha: olderParent,
      session: null,
      checks: ["fire", "watch"],
    });
    const { repo, sha } = repoWith(deferredLine + "\n");

    const result = await processChecksBatch(
      [checksRecord({ sha, parentSha: "a".repeat(40) })],
      {
        depsFor: depsForOver(repo),
        now: () => NOW,
        getRemainingTimeMs: () => Number.POSITIVE_INFINITY,
        requestId: "req-1",
      },
    );

    expect(result.batchItemFailures).toEqual([]);
    const lines = deferredLinesOf(repo);
    const resumed = lines.find((l) => l.event === "checks-resumed");
    expect(resumed).toMatchObject({ sha: olderSha, parentSha: olderParent });
    expect((resumed!.checks as string[]).sort()).toEqual(["fire", "watch"]);
    // No *new* checks-deferred line for this run's own sha: all four
    // checks finished (no runtime configured — each answers at once).
    // The one checks-deferred line present is the backlog entry this
    // run read in, seeded before the call — never written by it.
    expect(lines.filter((l) => l.event === "checks-deferred")).toHaveLength(1);
  });
});

describe("out of budget (criterion 6)", () => {
  it("reports a batch item failure and writes no checks-deferred line, on receives one to four", async () => {
    const { repo, sha } = repoWith();

    const result = await processChecksBatch(
      [checksRecord({ sha, parentSha: "a".repeat(40), receiveCount: 2 })],
      {
        depsFor: depsForOver(repo, () => 0),
        now: () => NOW,
        getRemainingTimeMs: () => 0,
        requestId: "req-1",
      },
    );

    expect(result.batchItemFailures).toEqual([{ itemIdentifier: "msg-1" }]);
    expect(deferredLinesOf(repo)).toHaveLength(0);
  });

  it("re-running the same message with time to spare finishes with no failure", async () => {
    const { repo, sha } = repoWith();

    await processChecksBatch(
      [checksRecord({ sha, parentSha: "a".repeat(40), receiveCount: 2 })],
      {
        depsFor: depsForOver(repo, () => 0),
        now: () => NOW,
        getRemainingTimeMs: () => 0,
        requestId: "req-1",
      },
    );
    expect(deferredLinesOf(repo)).toHaveLength(0);

    const redelivery = await processChecksBatch(
      [checksRecord({ sha, parentSha: "a".repeat(40), receiveCount: 3 })],
      {
        depsFor: depsForOver(repo),
        now: () => NOW,
        getRemainingTimeMs: () => Number.POSITIVE_INFINITY,
        requestId: "req-2",
      },
    );
    expect(redelivery.batchItemFailures).toEqual([]);
  });
});

describe("the fifth receive (criterion 7)", () => {
  it("appends a checks-deferred line and a service-error line before reporting the failure", async () => {
    const { repo, sha } = repoWith();

    const result = await processChecksBatch(
      [checksRecord({ sha, parentSha: "a".repeat(40), receiveCount: 5 })],
      {
        depsFor: depsForOver(repo, () => 0),
        now: () => NOW,
        getRemainingTimeMs: () => 0,
        requestId: "req-1",
      },
    );

    expect(result.batchItemFailures).toEqual([{ itemIdentifier: "msg-1" }]);
    const lines = deferredLinesOf(repo);
    const deferred = lines.find((l) => l.event === "checks-deferred");
    expect(deferred).toMatchObject({ sha, parentSha: "a".repeat(40) });
    const serviceError = lines.find((l) => l.event === "service-error");
    expect(serviceError).toMatchObject({ step: "checks-run-exhausted" });
  });

  it("a message missing sha or parentSha is logged and not retried", async () => {
    const { repo } = repoWith();
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    const result = await processChecksBatch(
      [
        {
          messageId: "msg-bad",
          body: JSON.stringify({ kind: "checks", owner: "majodali" }),
          receiveCount: 1,
        },
      ],
      {
        depsFor: depsForOver(repo),
        now: () => NOW,
        getRemainingTimeMs: () => Number.POSITIVE_INFINITY,
      },
    );
    logSpy.mockRestore();

    expect(result.batchItemFailures).toEqual([]);
  });
});

describe("the request scope and its own log line (criterion 16)", () => {
  it("logs a checks-run write-step line under a request scope naming the project and place", async () => {
    const { repo, sha } = repoWith();
    const logged: Array<Record<string, unknown>> = [];
    const logSpy = vi.spyOn(console, "log").mockImplementation((line) => {
      try {
        logged.push(JSON.parse(String(line)) as Record<string, unknown>);
      } catch {
        // ignore non-JSON lines
      }
    });

    await processChecksBatch(
      [checksRecord({ sha, parentSha: "a".repeat(40) })],
      {
        depsFor: depsForOver(repo),
        now: () => NOW,
        getRemainingTimeMs: () => Number.POSITIVE_INFINITY,
        requestId: "req-42",
      },
    );
    logSpy.mockRestore();

    const runLine = logged.find((l) => l.step === "checks-run");
    expect(runLine).toMatchObject({
      event: "write-step",
      requestId: "req-42",
      project: "majodali/project-orchestrator",
      place: "checks-run",
    });
  });
});
