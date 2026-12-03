import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createApp } from "../src/httpApp.js";
import type { CreateAppOptions } from "../src/httpApp.js";
import { journalPathFor, StateStore } from "../src/model/store.js";
import type { State } from "../src/model/schema.js";
import type { FireRuntime } from "../src/fire/run.js";
import type {
  CommitReader,
  ResolvedCommit,
} from "../src/planRegister/registerFetcher.js";
import { sampleState } from "./support/states.js";
import {
  FAKE_MCP_TOKEN,
  FakePullRequests,
  FakeRepository,
  NOW,
  SHA_A,
  viewEnv,
} from "./support/view.js";

/**
 * The post-commit checks' own time budget (P2-N171, criteria 1 and 2):
 * a write answers once it commits, never held for a check still
 * running past its budget; what did not finish is journaled as
 * `checks-deferred`, for the next write's own checks to resume.
 */

const ORIGINAL_ENV = { ...process.env };

function repoWith(state: State): FakeRepository {
  const repo = new FakeRepository();
  repo.heads.set("main", SHA_A);
  repo.setFile(SHA_A, "orchestration/state.json", JSON.stringify(state));
  repo.setFile(
    SHA_A,
    journalPathFor(NOW),
    '{"ts":"2026-10-01T00:00:00Z","event":"accepted","task":"T001"}\n',
  );
  return repo;
}

function appOver(
  repo: FakeRepository,
  state: Partial<CreateAppOptions["state"]> = {},
) {
  const store = new StateStore({ reader: repo, writer: repo, now: () => NOW });
  return createApp({
    state: {
      store,
      now: () => NOW,
      pullRequests: new FakePullRequests(),
      ...state,
    },
  });
}

async function call(
  app: ReturnType<typeof createApp>,
  name: string,
  args: Record<string, unknown> = {},
) {
  const res = await app.request("/mcp/majodali/project-orchestrator", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: `Bearer ${FAKE_MCP_TOKEN}`,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
  expect(res.status).toBe(200);
  const body = (await res.json()) as {
    result: {
      isError?: boolean;
      structuredContent?: Record<string, unknown>;
      content: Array<{ text: string }>;
    };
  };
  return body.result;
}

/** A `CommitReader` whose `readFileAtSha` never resolves on its first
 * call — the stand-in for a fire check's settings read that simply
 * never comes back within the gateway's own time limit — and answers
 * quickly, with no fire configuration, on every call after that: the
 * transient slowness a later write's own checks resume past. */
function hangingThenFastReader(): CommitReader {
  let calls = 0;
  return {
    owner: "majodali",
    repo: "project-orchestrator",
    resolveRef: (): Promise<ResolvedCommit> =>
      Promise.resolve({ ref: "main", sha: SHA_A }),
    readFileAtSha: (): Promise<string> => {
      calls += 1;
      return calls === 1 ? new Promise(() => {}) : Promise.resolve("{}");
    },
  };
}

function deferredLines(repo: FakeRepository): Array<Record<string, unknown>> {
  const lines: Array<Record<string, unknown>> = [];
  for (const commit of repo.commits) {
    for (const [path, content] of commit.files) {
      if (!path.startsWith("orchestration/journal/")) continue;
      for (const raw of content.trim().split("\n")) {
        if (raw === "") continue;
        const obj = JSON.parse(raw) as Record<string, unknown>;
        if (obj.event === "checks-deferred" || obj.event === "checks-resumed") {
          lines.push(obj);
        }
      }
    }
  }
  return lines;
}

beforeEach(() => viewEnv());
afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
  vi.useRealTimers();
});

describe("the post-commit checks' time budget (criteria 1 and 2)", () => {
  it("answers a committed write at once, even though the fire check never finishes within budget, and journals what it could not finish", async () => {
    vi.useFakeTimers();
    const repo = repoWith(sampleState());
    const fireRuntime: FireRuntime = {
      settingsReader: hangingThenFastReader(),
      getToken: async () => "sk-ant-oat01-fake",
      fire: (): Promise<never> => new Promise(() => {}),
      now: () => NOW,
    };
    const app = appOver(repo, {
      fire: fireRuntime,
      // remainingBudgetMs = 6000 - CHECK_TIME_MARGIN_MS (5000) = 1000ms.
      getRemainingTimeMs: () => 6000,
    });

    const resultPromise = call(app, "node_update", {
      nodeId: "P1-N006",
      stage: "executing",
      reason: "work started",
      session: "test-session",
      ownerInstruction: "the owner dictated this change",
    });
    await vi.advanceTimersByTimeAsync(1000);
    const result = await resultPromise;

    expect(result.isError).toBeUndefined();
    const content = result.structuredContent!;
    expect(content.committed).toBe(true);
    expect(content.nodeId).toBe("P1-N006");

    // The node's own write, plus one more commit recording what the
    // checks could not finish in time (criterion 2) — never a third,
    // and never an error, however long the fire check itself keeps
    // running in the background.
    expect(repo.commits).toHaveLength(2);
    const deferred = deferredLines(repo);
    expect(deferred).toHaveLength(1);
    expect(deferred[0]).toMatchObject({
      event: "checks-deferred",
      sha: repo.commits[0]!.sha,
      parentSha: SHA_A,
      session: "test-session",
      checks: ["fire", "watch", "run-done", "triager"],
    });
  });

  it("resumes a deferred watch check on the next write, against the deferred write's own commit pair", async () => {
    vi.useFakeTimers();
    const repo = repoWith(sampleState());
    const fireRuntime: FireRuntime = {
      settingsReader: hangingThenFastReader(),
      getToken: async () => "sk-ant-oat01-fake",
      fire: (): Promise<never> => new Promise(() => {}),
      now: () => NOW,
    };
    const app = appOver(repo, {
      fire: fireRuntime,
      getRemainingTimeMs: () => 6000,
    });

    const firstPromise = call(app, "node_update", {
      nodeId: "P1-N006",
      stage: "executing",
      reason: "work started",
      session: "test-session",
      ownerInstruction: "the owner dictated this change",
    });
    await vi.advanceTimersByTimeAsync(1000);
    await firstPromise;
    expect(deferredLines(repo)).toHaveLength(1);

    vi.useRealTimers();
    // A second write with time to spare (no deadline at all): its own
    // checks resume the first write's before continuing.
    const second = await call(app, "node_update", {
      nodeId: "P1-N006",
      note: "a second write",
      reason: "noting the second write",
      session: "test-session-2",
      ownerInstruction: "the owner dictated this change",
    });
    expect(second.isError).toBeUndefined();

    const lines = deferredLines(repo);
    const resumed = lines.find((l) => l.event === "checks-resumed");
    expect(resumed).toMatchObject({
      sha: repo.commits[0]!.sha,
      parentSha: SHA_A,
    });
    expect((resumed!.checks as string[]).sort()).toEqual([
      "fire",
      "run-done",
      "triager",
      "watch",
    ]);
  });
});
