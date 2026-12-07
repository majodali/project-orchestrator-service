import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../src/httpApp.js";
import type { FireRuntime } from "../src/fire/run.js";
import { journalPathFor, StateStore } from "../src/model/store.js";
import { node, stateJson } from "./support/states.js";
import type { State } from "../src/model/schema.js";
import {
  FAKE_MCP_TOKEN,
  FakePullRequests,
  FakeRepository,
  NOW,
  SHA_A,
  viewEnv,
} from "./support/view.js";

/**
 * One of the service's own symptoms (P5-N113, criterion 6): a fire
 * whose session answered with an identifier but went on to open no
 * task at all, read with `answeredFires` once its window has passed
 * — never recorded twice for the same `fired-session` line.
 */

const ORIGINAL_ENV = { ...process.env };

function planState(): State {
  return {
    schema: 0,
    project: "majodali/project-orchestrator",
    nodes: [
      node({
        id: "P1-N003",
        title: "The part to build",
        stage: "specified",
        nextStep: "execute",
      }),
    ],
    tasks: [],
    decisions: [],
  };
}

function repoWithFireSettings(oldBareFire: boolean): FakeRepository {
  const repo = new FakeRepository();
  repo.heads.set("main", SHA_A);
  repo.setFile(SHA_A, "orchestration/state.json", stateJson(planState()));
  repo.setFile(
    SHA_A,
    "orchestration/orchestrator.json",
    // No repositories configured: a candidate's fire is always
    // "no-task-configured", logged and never attempted — the check
    // still runs, over a journal this test controls directly.
    JSON.stringify({ fire: { enabled: true, repositories: {} } }),
  );
  const oldTs = new Date(NOW.getTime() - 7 * 3600 * 1000)
    .toISOString()
    .replace(/\.\d{3}Z$/, "Z");
  repo.setFile(
    SHA_A,
    journalPathFor(NOW),
    oldBareFire
      ? JSON.stringify({
          ts: oldTs,
          event: "fired-session",
          node: "P1-N003",
          step: "execute",
          task: "trig_implementer_p1",
          sessionId: "cse_bare",
          sessionUrl: "https://claude.ai/code/session_bare",
        }) + "\n"
      : "",
  );
  return repo;
}

function appOver(repo: FakeRepository) {
  const store = new StateStore({ reader: repo, writer: repo, now: () => NOW });
  const fire: FireRuntime = {
    settingsReader: repo,
    getToken: async () => "sk-ant-oat01-fake",
    fire: async () => {
      throw new Error("should not fire: no repositories are configured");
    },
    now: () => NOW,
  };
  return createApp({
    state: {
      store,
      now: () => NOW,
      pullRequests: new FakePullRequests(),
      fire,
    },
  });
}

async function call(
  app: ReturnType<typeof createApp>,
  name: string,
  args: Record<string, unknown>,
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

function stateAtHead(repo: FakeRepository): State {
  return JSON.parse(
    repo.files.get(repo.heads.get("main")!)!.get("orchestration/state.json")!,
  ) as State;
}

beforeEach(() => viewEnv());
afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

describe("bare fire symptoms (P5-N113, criterion 6)", () => {
  it("records one entry, naming the node, the step and the time, once the fired session's window has passed with no task opened", async () => {
    const repo = repoWithFireSettings(true);
    const app = appOver(repo);

    const opened = await call(app, "task_open", {
      nodeId: "P1-N003",
      step: "execute",
      taken: "assistant",
      session: "cse_other",
    });
    expect(opened.isError).toBeUndefined();

    expect(stateAtHead(repo).improvements).toMatchObject([
      {
        source: "service",
        by: "service",
        place: { node: "P1-N003" },
        text: expect.stringContaining(
          "Bare fire: P1-N003 execute fired 2026-10-30T05:00:00Z (task trig_implementer_p1) started a session that opened no task.",
        ),
      },
    ]);

    // Run the check again over the same journal: the same fire is
    // never recorded twice.
    const updated = await call(app, "node_update", {
      nodeId: "P1-N003",
      reason: "A later, unrelated edit.",
      note: "updated",
      ownerInstruction: "the owner dictated this change",
    });
    expect(updated.isError).toBeUndefined();
    expect(stateAtHead(repo).improvements).toHaveLength(1);
  });

  it("records nothing for a fired session still inside its window", async () => {
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_A);
    repo.setFile(SHA_A, "orchestration/state.json", stateJson(planState()));
    repo.setFile(
      SHA_A,
      "orchestration/orchestrator.json",
      JSON.stringify({ fire: { enabled: true, repositories: {} } }),
    );
    const recentTs = new Date(NOW.getTime() - 1 * 3600 * 1000)
      .toISOString()
      .replace(/\.\d{3}Z$/, "Z");
    repo.setFile(
      SHA_A,
      journalPathFor(NOW),
      JSON.stringify({
        ts: recentTs,
        event: "fired-session",
        node: "P1-N003",
        step: "execute",
        task: "trig_implementer_p1",
        sessionId: "cse_recent",
        sessionUrl: "https://claude.ai/code/session_recent",
      }) + "\n",
    );
    const app = appOver(repo);

    const opened = await call(app, "task_open", {
      nodeId: "P1-N003",
      step: "execute",
      taken: "assistant",
      session: "cse_other",
    });
    expect(opened.isError).toBeUndefined();
    expect(stateAtHead(repo).improvements).toBeUndefined();
  });

  it("records nothing when no fired session has gone unanswered", async () => {
    const repo = repoWithFireSettings(false);
    const app = appOver(repo);

    const opened = await call(app, "task_open", {
      nodeId: "P1-N003",
      step: "execute",
      taken: "assistant",
      session: "cse_other",
    });
    expect(opened.isError).toBeUndefined();
    expect(stateAtHead(repo).improvements).toBeUndefined();
  });
});
