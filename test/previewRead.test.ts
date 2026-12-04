import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../src/httpApp.js";
import { StateStore } from "../src/model/store.js";
import type { State } from "../src/model/schema.js";
import { node, stateJson, task } from "./support/states.js";
import {
  FAKE_MCP_TOKEN,
  FakePullRequestDetails,
  FakePullRequests,
  FakeRepository,
  NOW,
  SHA_A,
  viewEnv,
} from "./support/view.js";

/**
 * `preview_read` (P2-N127): answers a reading only for a check node
 * whose `verify` task the calling session holds open, refusing any
 * other node or caller by naming why.
 */

const ORIGINAL_ENV = { ...process.env };
const ENDPOINT = "https://preview.example.execute-api.us-west-2.amazonaws.com";
const SECRET = "project-orchestrator-service-preview/mcp-auth-token";
const PROJECT_PATH = "majodali/orchestrator-preview";
const DEPLOY =
  `majodali/project-orchestrator|.github/workflows/preview.yml|${ENDPOINT}` +
  `|${SECRET}|${PROJECT_PATH}`;
const PR = "majodali/project-orchestrator#51";
const TOKEN = "fake-preview-bearer-token";
const SESSION = "session-under-test";

function plan(): State {
  return {
    schema: 0,
    project: "majodali/project-orchestrator",
    nodes: [
      node({ id: "P1-N001", title: "The line of work", stage: "broken-down" }),
      node({
        id: "P1-N002",
        title: "The part to build",
        stage: "verifying",
        parent: "P1-N001",
      }),
      node({
        id: "P1-N003",
        title: "Verification of The part to build",
        kind: "check",
        stage: "specified",
        parent: "P1-N002",
        outcome: "P1-N002 is verified against its outcome.",
      }),
    ],
    tasks: [task({ id: "T001", node: "P1-N002", pr: PR, step: "execute" })],
    decisions: [],
  };
}

function repoWith(state: State): FakeRepository {
  const repo = new FakeRepository();
  repo.heads.set("main", SHA_A);
  repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
  return repo;
}

function fakeFetch(opts: { identityCommit?: string } = {}): typeof fetch {
  return (async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/health")) {
      return Response.json({ status: "ok" });
    }
    if (url.includes("/mcp/")) {
      const auth = (init?.headers as Record<string, string>)?.Authorization;
      if (auth !== `Bearer ${TOKEN}`) {
        return Response.json(
          { error: { message: "unauthorized" } },
          { status: 401 },
        );
      }
      return Response.json({
        result: {
          structuredContent: { commit: opts.identityCommit ?? "a".repeat(40) },
        },
      });
    }
    throw new Error(`unexpected request: ${url}`);
  }) as typeof fetch;
}

function appOver(
  repo: FakeRepository,
  pullRequestDetails = new FakePullRequestDetails(),
  previewFetch: typeof fetch = fakeFetch(),
) {
  const store = new StateStore({ reader: repo, writer: repo, now: () => NOW });
  return createApp({
    state: {
      store,
      now: () => NOW,
      pullRequests: new FakePullRequests(),
      pullRequestDetails,
      previewRead: {
        getToken: async () => TOKEN,
        fetchImpl: previewFetch,
        now: () => NOW,
      },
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
  const body = (await res.json()) as { result: Record<string, unknown> };
  return body.result as {
    isError?: boolean;
    structuredContent?: Record<string, unknown>;
    content: Array<{ text: string }>;
  };
}

async function openedVerify(
  repo: FakeRepository,
  pullRequestDetails?: FakePullRequestDetails,
  previewFetch?: typeof fetch,
) {
  const app = appOver(repo, pullRequestDetails, previewFetch);
  const opened = await call(app, "task_open", {
    nodeId: "P1-N003",
    step: "verify",
    taken: "assistant",
    session: SESSION,
  });
  expect(opened.isError).toBeFalsy();
  return app;
}

beforeEach(() => viewEnv());
afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

describe("preview_read", () => {
  it("answers a reading for the check node whose verify task the session holds open", async () => {
    process.env.PREVIEW_DEPLOYS = DEPLOY;
    const details = new FakePullRequestDetails();
    details.set(PR, { mergeCommitSha: "a".repeat(40) });
    const repo = repoWith(plan());
    const app = await openedVerify(repo, details);
    const answer = await call(app, "preview_read", {
      nodeId: "P1-N003",
      session: SESSION,
    });
    expect(answer.isError).toBeFalsy();
    expect(answer.structuredContent!.serves).toBe(true);
    expect(answer.structuredContent!.endpoint).toBe(ENDPOINT);
    expect(answer.structuredContent!.project).toBe(PROJECT_PATH);
    expect(answer.structuredContent!.pullRequest).toBe(PR);
  });

  it("answers the same reading when called on the verified node itself", async () => {
    process.env.PREVIEW_DEPLOYS = DEPLOY;
    const details = new FakePullRequestDetails();
    details.set(PR, { mergeCommitSha: "a".repeat(40) });
    const repo = repoWith(plan());
    const app = await openedVerify(repo, details);
    const answer = await call(app, "preview_read", {
      nodeId: "P1-N002",
      session: SESSION,
    });
    expect(answer.isError).toBeFalsy();
    expect(answer.structuredContent!.pullRequest).toBe(PR);
  });

  it("makes a named call and answers its own result", async () => {
    process.env.PREVIEW_DEPLOYS = DEPLOY;
    const repo = repoWith(plan());
    const app = await openedVerify(repo);
    const answer = await call(app, "preview_read", {
      nodeId: "P1-N003",
      session: SESSION,
      call: { name: "service_identity", arguments: {} },
    });
    expect(answer.isError).toBeFalsy();
    expect(answer.structuredContent!.call).toMatchObject({
      name: "service_identity",
      isError: false,
    });
  });

  it("refuses an unknown node, naming it", async () => {
    const repo = repoWith(plan());
    const app = await openedVerify(repo);
    const answer = await call(app, "preview_read", {
      nodeId: "P9-N999",
      session: SESSION,
    });
    expect(answer.isError).toBe(true);
    expect(answer.content[0]!.text).toContain("P9-N999");
  });

  it("refuses a node that is neither a check node nor carries one", async () => {
    const repo = repoWith(plan());
    const app = await openedVerify(repo);
    const answer = await call(app, "preview_read", {
      nodeId: "P1-N001",
      session: SESSION,
    });
    expect(answer.isError).toBe(true);
    expect(answer.content[0]!.text).toContain("check node");
  });

  it("refuses a check node with no open task", async () => {
    const state = plan();
    state.tasks = [];
    const repo = repoWith(state);
    const app = appOver(repo);
    const answer = await call(app, "preview_read", {
      nodeId: "P1-N003",
      session: SESSION,
    });
    expect(answer.isError).toBe(true);
    expect(answer.content[0]!.text).toContain("no open task");
  });

  it("refuses when the open task's step is not verify", async () => {
    const state = plan();
    state.nodes[1]!.stage = "specified";
    state.tasks = [
      task({
        id: "T001",
        node: "P1-N003",
        step: "execute",
        status: "open",
        session: SESSION,
      }),
    ];
    const repo = repoWith(state);
    const app = appOver(repo);
    const answer = await call(app, "preview_read", {
      nodeId: "P1-N003",
      session: SESSION,
    });
    expect(answer.isError).toBe(true);
    expect(answer.content[0]!.text).toContain("not verify");
  });

  it("refuses when the caller's session does not match the open task's", async () => {
    const repo = repoWith(plan());
    const app = await openedVerify(repo);
    const answer = await call(app, "preview_read", {
      nodeId: "P1-N003",
      session: "a-different-session",
    });
    expect(answer.isError).toBe(true);
    expect(answer.content[0]!.text).toContain("was not opened by this session");
  });

  it("refuses when the verified node has no pull request", async () => {
    const state = plan();
    state.tasks = [
      task({ id: "T001", node: "P1-N002", step: "execute", pr: null }),
    ];
    const repo = repoWith(state);
    const app = await openedVerify(repo);
    const answer = await call(app, "preview_read", {
      nodeId: "P1-N003",
      session: SESSION,
    });
    expect(answer.isError).toBe(true);
    expect(answer.content[0]!.text).toContain("has no pull request");
  });

  it("refuses when the verified node has more than one pull request and none is named", async () => {
    const SECOND_PR = "majodali/project-orchestrator#52";
    const state = plan();
    state.tasks.push(
      task({ id: "T002", node: "P1-N002", pr: SECOND_PR, step: "execute" }),
    );
    const repo = repoWith(state);
    const app = await openedVerify(repo);
    const answer = await call(app, "preview_read", {
      nodeId: "P1-N003",
      session: SESSION,
    });
    expect(answer.isError).toBe(true);
    expect(answer.content[0]!.text).toContain("more than one pull request");
  });

  it("reads the pull request named, among several", async () => {
    const SECOND_PR = "majodali/project-orchestrator#52";
    process.env.PREVIEW_DEPLOYS = DEPLOY;
    const state = plan();
    state.tasks.push(
      task({ id: "T002", node: "P1-N002", pr: SECOND_PR, step: "execute" }),
    );
    const repo = repoWith(state);
    const app = await openedVerify(repo);
    const answer = await call(app, "preview_read", {
      nodeId: "P1-N003",
      session: SESSION,
      pullRequest: SECOND_PR,
    });
    expect(answer.isError).toBeFalsy();
    expect(answer.structuredContent!.pullRequest).toBe(SECOND_PR);
  });

  it("refuses a pull request name that is not one of the verified node's", async () => {
    const repo = repoWith(plan());
    const app = await openedVerify(repo);
    const answer = await call(app, "preview_read", {
      nodeId: "P1-N003",
      session: SESSION,
      pullRequest: "majodali/project-orchestrator#999",
    });
    expect(answer.isError).toBe(true);
    expect(answer.content[0]!.text).toContain("is not one of");
  });

  it("refuses a repository with no PREVIEW_DEPLOYS item", async () => {
    const repo = repoWith(plan());
    const app = await openedVerify(repo);
    const answer = await call(app, "preview_read", {
      nodeId: "P1-N003",
      session: SESSION,
    });
    expect(answer.isError).toBe(true);
    expect(answer.content[0]!.text).toContain("no PREVIEW_DEPLOYS item");
  });

  it("refuses a repository whose item has no reading configured (three fields)", async () => {
    process.env.PREVIEW_DEPLOYS =
      "majodali/project-orchestrator|.github/workflows/preview.yml|" + ENDPOINT;
    const repo = repoWith(plan());
    const app = await openedVerify(repo);
    const answer = await call(app, "preview_read", {
      nodeId: "P1-N003",
      session: SESSION,
    });
    expect(answer.isError).toBe(true);
    expect(answer.content[0]!.text).toContain("no reading configured");
  });

  it("never carries the token, even in a refusal", async () => {
    process.env.PREVIEW_DEPLOYS = DEPLOY;
    const repo = repoWith(plan());
    const app = await openedVerify(repo);
    const answer = await call(app, "preview_read", {
      nodeId: "P9-N999",
      session: SESSION,
    });
    expect(JSON.stringify(answer)).not.toContain(TOKEN);
  });
});
