import { afterEach, describe, expect, it, vi } from "vitest";

import {
  HEARTBEAT_INTERVAL_SECONDS,
  HEARTBEAT_REPLACE_AT_RECEIVE,
  HEARTBEAT_SESSION,
  isHeartbeatMessageBody,
  parseHeartbeatMessage,
  processHeartbeatBatch,
  type HeartbeatRecord,
  type HeartbeatRunDeps,
} from "../src/fire/heartbeatConsumer.js";
import type { HeartbeatMessageBody } from "../src/fire/heartbeatQueue.js";
import {
  peekPendingCheckSkips,
  resetPendingCheckSkipsForTests,
} from "../src/fire/checkSkip.js";
import {
  githubRateLimitTrackerForTests,
  resetDefaultRegisterFetcherForTests,
} from "../src/planRegister/defaultFetcher.js";
import { journalPathFor, StateStore, STATE_PATH } from "../src/model/store.js";
import type { PostCommitChecksDeps } from "../src/model/postCommitChecks.js";
import type { FireRuntime } from "../src/fire/run.js";
import { node, stateJson } from "./support/states.js";
import { FakeRepository, NOW } from "./support/view.js";

/**
 * The heartbeat's receive side (node P2-N293): one tick, in order —
 * the time recorded before anything else, the low-allowance guard,
 * the fire check at head, and the replace-or-sleep step that keeps it
 * off the dead-letter queue.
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

class FakeHeartbeatQueue {
  sent: HeartbeatMessageBody[] = [];
  extended: Array<{ receiptHandle: string; seconds: number }> = [];
  sendResult = true;

  async send(body: HeartbeatMessageBody): Promise<boolean> {
    this.sent.push(body);
    return this.sendResult;
  }

  async extend(receiptHandle: string, seconds: number): Promise<void> {
    this.extended.push({ receiptHandle, seconds });
  }
}

class FakeRecordStore {
  written: Array<{ owner: string; repo: string; at: string }> = [];
  readResult: { at: string } | null = null;
  readError: Error | undefined;

  async read(): Promise<{ at: string } | null> {
    if (this.readError) throw this.readError;
    return this.readResult;
  }

  async write(owner: string, repo: string, at: string): Promise<void> {
    this.written.push({ owner, repo, at });
  }
}

function heartbeatRecord(
  overrides: Partial<{
    body: Record<string, unknown>;
    receiveCount: number;
    receiptHandle: string;
  }> = {},
): HeartbeatRecord {
  const body = {
    kind: "heartbeat",
    owner: PROJECT.owner,
    repo: PROJECT.repo,
    ...overrides.body,
  };
  return {
    messageId: "hb-1",
    receiptHandle: overrides.receiptHandle ?? "receipt-1",
    body: JSON.stringify(body),
    receiveCount: overrides.receiveCount ?? 1,
  };
}

type HeartbeatDepsFor = HeartbeatRunDeps["depsFor"];

function depsForOver(
  repo: FakeRepository,
  fireRuntime: () => FireRuntime | undefined = () => undefined,
): HeartbeatDepsFor {
  return (): Pick<PostCommitChecksDeps, "store" | "fireRuntime"> => ({
    store: () => new StateStore({ reader: repo, writer: repo, now: () => NOW }),
    fireRuntime,
  });
}

function deps(overrides: Partial<HeartbeatRunDeps> = {}): HeartbeatRunDeps {
  const { repo } = repoWith();
  return {
    depsFor: depsForOver(repo),
    queue: new FakeHeartbeatQueue(),
    visibility: new FakeHeartbeatQueue(),
    recordStore: new FakeRecordStore(),
    now: () => NOW,
    getRemainingTimeMs: () => Number.POSITIVE_INFINITY,
    ...overrides,
  };
}

/** A GitHub answer low enough to count as the allowance being low —
 * `LOW_ALLOWANCE_SHARE` is 0.1, so 5% remaining qualifies — recorded
 * on the module-level tracker every `isGithubAllowanceLow` call reads
 * (node P2-N179, criterion 3; the same fake `test/checksConsumer.test.ts`
 * uses). */
function recordLowAllowance(): void {
  githubRateLimitTrackerForTests().record({
    ok: true,
    status: 200,
    headers: {
      get: (name: string) =>
        ({
          "x-ratelimit-remaining": "50",
          "x-ratelimit-limit": "5000",
          "x-ratelimit-reset": "9999999999",
        })[name.toLowerCase()] ?? null,
    },
  } as unknown as Response);
}

afterEach(() => {
  vi.restoreAllMocks();
  resetDefaultRegisterFetcherForTests();
  resetPendingCheckSkipsForTests();
  githubRateLimitTrackerForTests().resetForTests();
});

describe("isHeartbeatMessageBody / parseHeartbeatMessage", () => {
  it("recognises a heartbeat body and no other", () => {
    expect(
      isHeartbeatMessageBody(
        JSON.stringify({ kind: "heartbeat", owner: "a", repo: "b" }),
      ),
    ).toBe(true);
    expect(isHeartbeatMessageBody(JSON.stringify({ kind: "checks" }))).toBe(
      false,
    );
    expect(isHeartbeatMessageBody("not json")).toBe(false);
  });

  it("parses owner and repo, null on anything missing either", () => {
    expect(
      parseHeartbeatMessage(JSON.stringify({ owner: "a", repo: "b" })),
    ).toEqual({ owner: "a", repo: "b" });
    expect(parseHeartbeatMessage(JSON.stringify({ owner: "a" }))).toBeNull();
    expect(parseHeartbeatMessage("not json")).toBeNull();
  });
});

describe("processHeartbeatBatch: routing and plumbing", () => {
  it("records the tick's time before anything else, then sleeps by extending the message's own visibility", async () => {
    const queue = new FakeHeartbeatQueue();
    const recordStore = new FakeRecordStore();
    const d = deps({ queue, visibility: queue, recordStore });
    const result = await processHeartbeatBatch([heartbeatRecord()], d);

    expect(recordStore.written).toEqual([
      {
        owner: PROJECT.owner,
        repo: PROJECT.repo,
        at: NOW.toISOString().replace(/\.\d{3}Z$/, "Z"),
      },
    ]);
    expect(queue.extended).toEqual([
      { receiptHandle: "receipt-1", seconds: HEARTBEAT_INTERVAL_SECONDS },
    ]);
    expect(queue.sent).toHaveLength(0);
    // Extended, so this message is redelivered one interval later: a
    // batch item failure.
    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: "hb-1" }] });
  });

  it("replaces the message at receive count 4, deleting it with no batch item failure, and never extends it", async () => {
    const queue = new FakeHeartbeatQueue();
    const d = deps({ queue, visibility: queue });
    const result = await processHeartbeatBatch(
      [heartbeatRecord({ receiveCount: HEARTBEAT_REPLACE_AT_RECEIVE })],
      d,
    );

    expect(queue.sent).toEqual([
      { kind: "heartbeat", owner: PROJECT.owner, repo: PROJECT.repo },
    ]);
    expect(queue.extended).toHaveLength(0);
    expect(result).toEqual({ batchItemFailures: [] });
  });

  it("falls back to sleeping when the replacement's own send fails, never deleting the message", async () => {
    const queue = new FakeHeartbeatQueue();
    queue.sendResult = false;
    const d = deps({ queue, visibility: queue });
    const result = await processHeartbeatBatch(
      [heartbeatRecord({ receiveCount: HEARTBEAT_REPLACE_AT_RECEIVE })],
      d,
    );

    expect(queue.sent).toHaveLength(1);
    expect(queue.extended).toEqual([
      { receiptHandle: "receipt-1", seconds: HEARTBEAT_INTERVAL_SECONDS },
    ]);
    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: "hb-1" }] });
  });

  it("never reaches a fifth receive: receive count 4 always replaces before the queue's own maxReceiveCount of 5", async () => {
    const queue = new FakeHeartbeatQueue();
    await processHeartbeatBatch(
      [heartbeatRecord({ receiveCount: HEARTBEAT_REPLACE_AT_RECEIVE + 1 })],
      deps({ queue, visibility: queue }),
    );
    expect(queue.sent).toHaveLength(1);
    expect(queue.extended).toHaveLength(0);
  });

  it("below LOW_ALLOWANCE_SHARE makes no GitHub call: records the skip and still sleeps", async () => {
    recordLowAllowance();
    const fireRuntimeCalls: number[] = [];
    const { repo } = repoWith();
    const queue = new FakeHeartbeatQueue();
    const d = deps({
      queue,
      visibility: queue,
      depsFor: depsForOver(repo, () => {
        fireRuntimeCalls.push(1);
        return undefined;
      }),
    });

    await processHeartbeatBatch([heartbeatRecord()], d);

    expect(fireRuntimeCalls).toHaveLength(0);
    const skips = peekPendingCheckSkips();
    expect(skips).toHaveLength(1);
    expect(skips[0]).toMatchObject({
      check: "heartbeat",
      reason: "github-rate-limit-low",
    });
    expect(queue.extended).toHaveLength(1);
  });

  it("an unparseable body, or one missing owner or repo, is logged and deleted rather than retried", async () => {
    const logged: unknown[][] = [];
    const logSpy = vi.spyOn(console, "log").mockImplementation((...args) => {
      logged.push(args);
    });
    const queue = new FakeHeartbeatQueue();
    const recordStore = new FakeRecordStore();
    const d = deps({ queue, visibility: queue, recordStore });

    const result = await processHeartbeatBatch(
      [heartbeatRecord({ body: { kind: "heartbeat", owner: undefined } })],
      d,
    );
    logSpy.mockRestore();

    expect(result).toEqual({ batchItemFailures: [] });
    expect(queue.extended).toHaveLength(0);
    expect(recordStore.written).toHaveLength(0);
    expect(
      logged.some((args) => String(args[0]).includes("heartbeat-message")),
    ).toBe(true);
  });

  it("a fire check that throws is recorded with recordServiceError and the tick still sleeps", async () => {
    const { repo } = repoWith();
    const queue = new FakeHeartbeatQueue();
    const brokenRuntime: FireRuntime = {
      settingsReader: {
        resolveRef: async () => {
          throw new Error("settings read boom");
        },
        readFileAtSha: async () => {
          throw new Error("settings read boom");
        },
      } as unknown as FireRuntime["settingsReader"],
      getToken: async () => "sk-ant-oat01-fake",
      fire: async () => {
        throw new Error("never reached");
      },
      now: () => NOW,
    };
    const d = deps({
      queue,
      visibility: queue,
      depsFor: depsForOver(repo, () => brokenRuntime),
    });

    const result = await processHeartbeatBatch([heartbeatRecord()], d);

    expect(queue.extended).toHaveLength(1);
    expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: "hb-1" }] });
    const journal = repo.files
      .get(repo.heads.get("main")!)!
      .get(journalPathFor(NOW))!;
    expect(journal).toContain("heartbeat-fire-check");
  });

  it("runs inside a request scope whose place is heartbeat, counting the GitHub calls a tick with nothing to fire spends", async () => {
    const logged: unknown[][] = [];
    const logSpy = vi.spyOn(console, "log").mockImplementation((...args) => {
      logged.push(args);
    });
    const queue = new FakeHeartbeatQueue();
    const d = deps({ queue, visibility: queue });

    await processHeartbeatBatch([heartbeatRecord()], d);
    logSpy.mockRestore();

    const githubCallsLine = logged
      .map((args) => {
        try {
          return JSON.parse(String(args[0])) as Record<string, unknown>;
        } catch {
          return null;
        }
      })
      .find((line) => line?.event === "github-calls");
    expect(githubCallsLine).toMatchObject({ place: "heartbeat" });
  });
});

describe("HEARTBEAT_SESSION", () => {
  it("is a plain, descriptive label, never an identifier that could be mistaken for a real session", () => {
    expect(HEARTBEAT_SESSION).toBe("the heartbeat");
  });
});
