import { afterEach, describe, expect, it, vi } from "vitest";

import {
  processHeartbeatBatch,
  type HeartbeatRunDeps,
} from "../src/fire/heartbeatConsumer.js";
import { parseJournal } from "../src/fire/ledger.js";
import type { FireResponse } from "../src/fire/client.js";
import type { FireRuntime } from "../src/fire/run.js";
import { journalPathFor, StateStore, STATE_PATH } from "../src/model/store.js";
import type { PostCommitChecksDeps } from "../src/model/postCommitChecks.js";
import { resetDefaultRegisterFetcherForTests } from "../src/planRegister/defaultFetcher.js";
import { resetPendingCheckSkipsForTests } from "../src/fire/checkSkip.js";
import { node, stateJson } from "./support/states.js";
import { FakeRepository, NOW } from "./support/view.js";

/**
 * End-to-end, criterion 9 (node P2-N293): a write offers a step; its
 * own checks run fails or runs out of its budget, so no `fired` line
 * follows it; no further write happens; the next tick fires that
 * step with no write between.
 */

const PROJECT = { owner: "majodali", repo: "project-orchestrator" };
const SERVICE_REPO = "majodali/project-orchestrator-service";

const ENABLED_SETTINGS = {
  fire: {
    enabled: true,
    repositories: {
      [SERVICE_REPO]: {
        implementer: { trig: "trig_impl", secret: "fire/impl" },
      },
    },
  },
};

const OK_RESPONSE: FireResponse = {
  type: "routine_fire",
  claudeCodeSessionId: "session_fired",
  claudeCodeSessionUrl: "https://claude.ai/code/session_fired",
};

function repoWith(): FakeRepository {
  const repo = new FakeRepository(PROJECT.owner, PROJECT.repo);
  const sha = "a".repeat(40);
  repo.heads.set("main", sha);
  repo.setFile(
    sha,
    STATE_PATH,
    stateJson({
      schema: 0,
      project: `${PROJECT.owner}/${PROJECT.repo}`,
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
    }),
  );
  // The step-offered line a real write would have appended, so the
  // tick's own `fired` line can carry `offeredForSeconds` too — not
  // this criterion's own ask, but the same journal this scenario would
  // really carry.
  repo.setFile(
    sha,
    journalPathFor(NOW),
    JSON.stringify({
      ts: "2026-10-30T11:50:00Z",
      event: "step-offered",
      node: "P2-N001",
      step: "execute",
    }),
  );
  repo.setFile(
    sha,
    "orchestration/orchestrator.json",
    JSON.stringify(ENABLED_SETTINGS),
  );
  return repo;
}

function fakeFireRuntime(
  repo: FakeRepository,
  fire: FireRuntime["fire"],
): FireRuntime {
  return {
    settingsReader: repo,
    getToken: async () => "sk-ant-oat01-fake",
    fire,
    now: () => NOW,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  resetDefaultRegisterFetcherForTests();
  resetPendingCheckSkipsForTests();
});

describe("processHeartbeatBatch fires an offered step with no write between (criterion 9)", () => {
  it("fires the node's offered execute step from a single tick, over the same journal a killed checks run would have left behind", async () => {
    const repo = repoWith();
    const commitsBeforeTick = repo.commits.length;
    let fireCalls = 0;
    const deps: HeartbeatRunDeps = {
      depsFor: (): Pick<PostCommitChecksDeps, "store" | "fireRuntime"> => ({
        store: () =>
          new StateStore({ reader: repo, writer: repo, now: () => NOW }),
        fireRuntime: () =>
          fakeFireRuntime(repo, async () => {
            fireCalls += 1;
            return OK_RESPONSE;
          }),
      }),
      queue: { send: async () => true },
      visibility: { extend: async () => {} },
      recordStore: undefined,
      now: () => NOW,
      getRemainingTimeMs: () => Number.POSITIVE_INFINITY,
    };

    const result = await processHeartbeatBatch(
      [
        {
          messageId: "hb-1",
          receiptHandle: "receipt-1",
          body: JSON.stringify({
            kind: "heartbeat",
            owner: PROJECT.owner,
            repo: PROJECT.repo,
          }),
          receiveCount: 1,
        },
      ],
      deps,
    );

    expect(fireCalls).toBe(1);
    // No `state-written` commit stood between the journal's own
    // step-offered line (already on disk before the tick ran) and the
    // tick's `fired` line: every commit this scenario makes is the
    // tick's own.
    const newCommits = repo.commits.slice(commitsBeforeTick);
    expect(
      newCommits.every((commit) =>
        [...commit.files.values()].every(
          (content) => !content.includes('"event":"state-written"'),
        ),
      ),
    ).toBe(true);

    const journal = repo.files
      .get(repo.heads.get("main")!)!
      .get(journalPathFor(NOW))!;
    const { fired } = parseJournal(journal);
    expect(fired).toHaveLength(1);
    expect(fired[0]).toMatchObject({
      node: "P2-N001",
      step: "execute",
      task: "trig_impl",
      // Ten minutes from the journal's own `step-offered` line to the
      // tick's `fired` line (criterion 8): the figure this class of
      // standstill is counted by.
      offeredForSeconds: 600,
    });

    // The tick's own batch item failure: it always sleeps (extends)
    // rather than being deleted, whatever it fired.
    expect(result.batchItemFailures).toEqual([{ itemIdentifier: "hb-1" }]);
  });
});
