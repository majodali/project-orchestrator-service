import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../src/httpApp.js";
import { ANSWER_BUDGETS, answerBytes } from "../src/model/answerBudgets.js";
import { StateStore } from "../src/model/store.js";
import type { State } from "../src/model/schema.js";
import { node, stateJson, task } from "./support/states.js";
import {
  FAKE_MCP_TOKEN,
  FakePreviewDispatch,
  FakePullRequestDetails,
  FakePullRequests,
  FakeRepository,
  NOW,
  SHA_A,
  viewEnv,
} from "./support/view.js";

const PREVIEW_TOKEN = "fake-preview-bearer-token";

function readingFetch(commit = "a".repeat(40)): typeof fetch {
  return (async (input: unknown) => {
    const url = String(input);
    if (url.endsWith("/health")) return Response.json({ status: "ok" });
    if (url.includes("/mcp/")) {
      return Response.json({ result: { structuredContent: { commit } } });
    }
    throw new Error(`unexpected request: ${url}`);
  }) as typeof fetch;
}

/**
 * At `task_open` of a `verify` step, when the verified node's
 * repository has a preview configured in `PREVIEW_DEPLOYS` and
 * carries a pull request, the service dispatches that pull request's
 * preview run (P2-N074).
 */

const ORIGINAL_ENV = { ...process.env };
const PR = "majodali/project-orchestrator#51";
const WORKFLOW = ".github/workflows/preview.yml";
const ENDPOINT = "https://preview.example.execute-api.us-west-2.amazonaws.com";
const DEPLOY = `majodali/project-orchestrator|${WORKFLOW}|${ENDPOINT}`;

/** A broken-down root with one specified leaf. */
function plan(): State {
  return {
    schema: 0,
    project: "majodali/project-orchestrator",
    nodes: [
      node({ id: "P1-N001", title: "The line of work", stage: "broken-down" }),
      node({
        id: "P1-N002",
        title: "The part to build",
        stage: "specified",
        parent: "P1-N001",
      }),
    ],
    tasks: [],
    decisions: [],
  };
}

function repoWith(state: State): FakeRepository {
  const repo = new FakeRepository();
  repo.heads.set("main", SHA_A);
  repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
  return repo;
}

function appOver(
  repo: FakeRepository,
  pullRequests = new FakePullRequests(),
  previewDispatch = new FakePreviewDispatch(),
  pullRequestDetails = new FakePullRequestDetails(),
  previewFetch?: typeof fetch,
) {
  const store = new StateStore({ reader: repo, writer: repo, now: () => NOW });
  return createApp({
    state: {
      store,
      now: () => NOW,
      pullRequests,
      previewDispatch,
      pullRequestDetails,
      ...(previewFetch
        ? {
            previewRead: {
              getToken: async () => PREVIEW_TOKEN,
              fetchImpl: previewFetch,
              now: () => NOW,
            },
          }
        : {}),
    },
  });
}

/** A test's bare `task_open` stands for a session claiming directly,
 * with no fired event behind it: it must name the way (P5-N010,
 * criterion 2), and the tests here are not testing which. */
function withTaken(
  name: string,
  args: Record<string, unknown>,
): Record<string, unknown> {
  if (name !== "task_open" || "taken" in args) return args;
  return { ...args, taken: "assistant" };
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
      params: { name, arguments: withTaken(name, args) },
    }),
  });
  const body = (await res.json()) as { result: Record<string, unknown> };
  return body.result as {
    isError?: boolean;
    structuredContent?: Record<string, unknown>;
    content: Array<{ text: string }>;
  };
}

/** Executes P1-N002 on `PR` and closes; answers the app. */
async function executed(
  repo: FakeRepository,
  prs: FakePullRequests,
  previewDispatch = new FakePreviewDispatch(),
) {
  const app = appOver(repo, prs, previewDispatch);
  prs.set(PR, { headSha: "1".repeat(40) });
  await call(app, "task_open", { nodeId: "P1-N002", step: "execute" });
  const closed = await call(app, "task_close", {
    taskId: "T001",
    status: "closed",
    summary: "Built.",
    pr: PR,
  });
  expect(closed.isError).toBeFalsy();
  return app;
}

beforeEach(() => viewEnv());
afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

describe("a verify claim's preview dispatch (P2-N074)", () => {
  it("dispatches the pull request's preview run when the repository has one configured", async () => {
    process.env.PREVIEW_DEPLOYS = DEPLOY;
    const repo = repoWith(plan());
    const prs = new FakePullRequests();
    const dispatch = new FakePreviewDispatch();
    const app = await executed(repo, prs, dispatch);
    const opened = await call(app, "task_open", {
      nodeId: "P1-N003",
      step: "verify",
    });
    expect(opened.isError).toBeFalsy();
    expect(dispatch.calls).toEqual([
      {
        owner: "majodali",
        repo: "project-orchestrator",
        workflowFile: WORKFLOW,
        pullRequestNumber: 51,
      },
    ]);
    expect(opened.structuredContent!.preview).toEqual([
      {
        pullRequest: PR,
        endpoint: ENDPOINT,
        workflow: `majodali/project-orchestrator ${WORKFLOW}`,
        dispatched: true,
        runsUrl: `https://github.com/majodali/project-orchestrator/actions/workflows/${WORKFLOW}`,
        note: expect.stringContaining("answers no run identifier"),
      },
    ]);
  });

  it("names a failed dispatch, with the manual fallback, and still commits the claim", async () => {
    process.env.PREVIEW_DEPLOYS = DEPLOY;
    const repo = repoWith(plan());
    const prs = new FakePullRequests();
    const dispatch = new FakePreviewDispatch();
    dispatch.failNext("could not dispatch: HTTP 403");
    const app = await executed(repo, prs, dispatch);
    const opened = await call(app, "task_open", {
      nodeId: "P1-N003",
      step: "verify",
    });
    expect(opened.isError).toBeFalsy();
    expect(opened.structuredContent!.taskId).toBe("T002");
    const preview = opened.structuredContent!.preview as Array<
      Record<string, unknown>
    >;
    expect(preview[0]!.dispatched).toBe(false);
    expect(preview[0]!.error).toContain("could not dispatch: HTTP 403");
    expect(preview[0]!.manualDispatch).toContain("gh workflow run");
    expect(preview[0]!.manualDispatch).toContain("-f pull_request_number=51");
  });

  it("answers exactly as it did before this node when no preview is configured", async () => {
    const repo = repoWith(plan());
    const prs = new FakePullRequests();
    const dispatch = new FakePreviewDispatch();
    const app = await executed(repo, prs, dispatch);
    const opened = await call(app, "task_open", {
      nodeId: "P1-N003",
      step: "verify",
    });
    expect(opened.isError).toBeFalsy();
    expect(opened.structuredContent!.preview).toBeUndefined();
    expect(dispatch.calls).toEqual([]);
  });

  it("answers exactly as it did before this node when the verified repository has no preview in the list", async () => {
    process.env.PREVIEW_DEPLOYS =
      "majodali/some-other-repo|.github/workflows/preview.yml|https://other.example";
    const repo = repoWith(plan());
    const prs = new FakePullRequests();
    const dispatch = new FakePreviewDispatch();
    const app = await executed(repo, prs, dispatch);
    const opened = await call(app, "task_open", {
      nodeId: "P1-N003",
      step: "verify",
    });
    expect(opened.structuredContent!.preview).toBeUndefined();
    expect(dispatch.calls).toEqual([]);
  });

  it("names a misconfigured PREVIEW_DEPLOYS rather than guessing, and still commits the claim", async () => {
    process.env.PREVIEW_DEPLOYS = "not-a-valid-item";
    const repo = repoWith(plan());
    const prs = new FakePullRequests();
    const dispatch = new FakePreviewDispatch();
    const app = await executed(repo, prs, dispatch);
    const opened = await call(app, "task_open", {
      nodeId: "P1-N003",
      step: "verify",
    });
    expect(opened.isError).toBeFalsy();
    expect(opened.structuredContent!.taskId).toBe("T002");
    expect(
      (opened.structuredContent!.preview as Record<string, unknown>).error,
    ).toContain("PREVIEW_DEPLOYS");
    expect(dispatch.calls).toEqual([]);
  });

  it("dispatches nothing when a node has no pull request yet", async () => {
    process.env.PREVIEW_DEPLOYS = DEPLOY;
    const repo = repoWith(plan());
    const dispatch = new FakePreviewDispatch();
    const app = appOver(repo, new FakePullRequests(), dispatch);
    await call(app, "task_open", { nodeId: "P1-N002", step: "execute" });
    const closed = await call(app, "task_close", {
      taskId: "T001",
      status: "closed",
      summary: "Built.",
      branch: "t001-p1-n002-build",
    });
    expect(closed.isError).toBeFalsy();
    expect(dispatch.calls).toEqual([]);
  });

  it("is never dispatched by task_next, only by the claim itself", async () => {
    process.env.PREVIEW_DEPLOYS = DEPLOY;
    const repo = repoWith(plan());
    const prs = new FakePullRequests();
    const dispatch = new FakePreviewDispatch();
    const app = await executed(repo, prs, dispatch);
    const next = await call(app, "task_next", { role: "reviewer" });
    expect(next.structuredContent!.next).toMatchObject({ step: "verify" });
    expect(
      (next.structuredContent!.next as Record<string, unknown>).preview,
    ).toBeUndefined();
    expect(dispatch.calls).toEqual([]);
  });

  it("dispatches each of a node's several pull requests", async () => {
    process.env.PREVIEW_DEPLOYS = DEPLOY;
    const SECOND_PR = "majodali/project-orchestrator#52";
    const state = plan();
    state.tasks.push(
      task({ id: "T001", node: "P1-N002", pr: PR, step: "execute" }),
      task({ id: "T002", node: "P1-N002", pr: SECOND_PR, step: "execute" }),
    );
    state.nodes[1]!.stage = "verifying";
    state.nodes.push(
      node({
        id: "P1-N003",
        title: "Verification of The part to build",
        kind: "check",
        stage: "specified",
        parent: "P1-N002",
        outcome: "P1-N002 is verified against its outcome.",
      }),
    );
    const repo = repoWith(state);
    const dispatch = new FakePreviewDispatch();
    const app = appOver(repo, new FakePullRequests(), dispatch);
    const opened = await call(app, "task_open", {
      nodeId: "P1-N003",
      step: "verify",
    });
    expect(opened.isError).toBeFalsy();
    expect(dispatch.calls.map((c) => c.pullRequestNumber)).toEqual([51, 52]);
    const preview = opened.structuredContent!.preview as Array<
      Record<string, unknown>
    >;
    expect(preview.map((p) => p.pullRequest)).toEqual([PR, SECOND_PR]);
  });

  it("does not dispatch a pull request in another repository, naming it not previewed (P2-N099, fault B)", async () => {
    process.env.PREVIEW_DEPLOYS = DEPLOY;
    const OTHER_REPO_PR = "majodali/another-repo#52";
    const state = plan();
    state.tasks.push(
      task({ id: "T001", node: "P1-N002", pr: PR, step: "execute" }),
      task({ id: "T002", node: "P1-N002", pr: OTHER_REPO_PR, step: "execute" }),
    );
    state.nodes[1]!.stage = "verifying";
    state.nodes.push(
      node({
        id: "P1-N003",
        title: "Verification of The part to build",
        kind: "check",
        stage: "specified",
        parent: "P1-N002",
        outcome: "P1-N002 is verified against its outcome.",
      }),
    );
    const repo = repoWith(state);
    const dispatch = new FakePreviewDispatch();
    const app = appOver(repo, new FakePullRequests(), dispatch);
    const opened = await call(app, "task_open", {
      nodeId: "P1-N003",
      step: "verify",
    });
    expect(opened.isError).toBeFalsy();
    // Only the pull request in the previewed repository is dispatched.
    expect(dispatch.calls).toEqual([
      {
        owner: "majodali",
        repo: "project-orchestrator",
        workflowFile: WORKFLOW,
        pullRequestNumber: 51,
      },
    ]);
    const preview = opened.structuredContent!.preview as Array<
      Record<string, unknown>
    >;
    const other = preview.find((p) => p.pullRequest === OTHER_REPO_PR)!;
    expect(other.dispatched).toBe(false);
    expect(other.previewed).toBe(false);
    expect(other.error).toContain("not in the previewed repository");
    expect(other.error).toContain("majodali/project-orchestrator");
  });

  it("dispatches nothing, naming it not previewed, when a node's only pull request is in another repository (P2-N099, fault B)", async () => {
    process.env.PREVIEW_DEPLOYS = DEPLOY;
    const OTHER_REPO_PR = "majodali/another-repo#52";
    const state = plan();
    state.tasks.push(
      task({ id: "T001", node: "P1-N002", pr: OTHER_REPO_PR, step: "execute" }),
    );
    state.nodes[1]!.stage = "verifying";
    state.nodes.push(
      node({
        id: "P1-N003",
        title: "Verification of The part to build",
        kind: "check",
        stage: "specified",
        parent: "P1-N002",
        outcome: "P1-N002 is verified against its outcome.",
      }),
    );
    const repo = repoWith(state);
    const dispatch = new FakePreviewDispatch();
    const app = appOver(repo, new FakePullRequests(), dispatch);
    const opened = await call(app, "task_open", {
      nodeId: "P1-N003",
      step: "verify",
    });
    expect(opened.isError).toBeFalsy();
    expect(dispatch.calls).toEqual([]);
    const preview = opened.structuredContent!.preview as Array<
      Record<string, unknown>
    >;
    expect(preview).toEqual([
      expect.objectContaining({
        pullRequest: OTHER_REPO_PR,
        dispatched: false,
        previewed: false,
      }),
    ]);
  });

  it("does not dispatch a pull request already known merged or closed (P2-N099, fault B)", async () => {
    process.env.PREVIEW_DEPLOYS = DEPLOY;
    const state = plan();
    state.tasks.push(
      task({ id: "T001", node: "P1-N002", pr: PR, step: "execute" }),
    );
    state.nodes[1]!.stage = "verifying";
    state.nodes.push(
      node({
        id: "P1-N003",
        title: "Verification of The part to build",
        kind: "check",
        stage: "specified",
        parent: "P1-N002",
        outcome: "P1-N002 is verified against its outcome.",
      }),
    );
    const repo = repoWith(state);
    const dispatch = new FakePreviewDispatch();
    const details = new FakePullRequestDetails();
    details.set(PR, { open: false });
    const app = appOver(repo, new FakePullRequests(), dispatch, details);
    const opened = await call(app, "task_open", {
      nodeId: "P1-N003",
      step: "verify",
    });
    expect(opened.isError).toBeFalsy();
    expect(dispatch.calls).toEqual([]);
    const preview = opened.structuredContent!.preview as Array<
      Record<string, unknown>
    >;
    expect(preview[0]!.dispatched).toBe(false);
    expect(preview[0]!.error).toContain("not open");
  });

  it("dispatches a pull request it could not check, naming why in its own pullRequests field (P2-N099, fault B)", async () => {
    process.env.PREVIEW_DEPLOYS = DEPLOY;
    const state = plan();
    state.tasks.push(
      task({ id: "T001", node: "P1-N002", pr: PR, step: "execute" }),
    );
    state.nodes[1]!.stage = "verifying";
    state.nodes.push(
      node({
        id: "P1-N003",
        title: "Verification of The part to build",
        kind: "check",
        stage: "specified",
        parent: "P1-N002",
        outcome: "P1-N002 is verified against its outcome.",
      }),
    );
    const repo = repoWith(state);
    const dispatch = new FakePreviewDispatch();
    const details = new FakePullRequestDetails();
    details.fail(PR, "could not read it: HTTP 500");
    const app = appOver(repo, new FakePullRequests(), dispatch, details);
    const opened = await call(app, "task_open", {
      nodeId: "P1-N003",
      step: "verify",
    });
    expect(opened.isError).toBeFalsy();
    expect(dispatch.calls.map((c) => c.pullRequestNumber)).toEqual([51]);
    const preview = opened.structuredContent!.preview as Array<
      Record<string, unknown>
    >;
    expect(preview[0]!.dispatched).toBe(true);
    const pullRequests = opened.structuredContent!.pullRequests as {
      unreadable: Array<{ ref: string; reason: string }>;
    };
    expect(pullRequests.unreadable).toEqual([
      { ref: PR, reason: "could not read it: HTTP 500" },
    ]);
  });
});

describe("a reading nested in the claim's preview entry (P2-N127)", () => {
  const TOKEN_SECRET = "project-orchestrator-service-preview/mcp-auth-token";
  const PROJECT_PATH = "majodali/orchestrator-preview";
  const DEPLOY_WITH_READING = `${DEPLOY}|${TOKEN_SECRET}|${PROJECT_PATH}`;

  it("nests a reading in the dispatched entry, leaving the dispatch's own fields unchanged", async () => {
    process.env.PREVIEW_DEPLOYS = DEPLOY_WITH_READING;
    const repo = repoWith(plan());
    const prs = new FakePullRequests();
    const dispatch = new FakePreviewDispatch();
    const commit = "a".repeat(40);
    const details = new FakePullRequestDetails();
    details.set(PR, { mergeCommitSha: commit });
    const app = appOver(repo, prs, dispatch, details, readingFetch(commit));
    prs.set(PR, { headSha: "1".repeat(40) });
    await call(app, "task_open", { nodeId: "P1-N002", step: "execute" });
    await call(app, "task_close", {
      taskId: "T001",
      status: "closed",
      summary: "Built.",
      pr: PR,
    });
    const opened = await call(app, "task_open", {
      nodeId: "P1-N003",
      step: "verify",
    });
    expect(opened.isError).toBeFalsy();
    const preview = opened.structuredContent!.preview as Array<
      Record<string, unknown>
    >;
    expect(preview[0]!.dispatched).toBe(true);
    expect(preview[0]!.endpoint).toBe(ENDPOINT);
    const reading = preview[0]!.reading as Record<string, unknown>;
    expect(reading.serves).toBe(true);
    expect(reading.pullRequest).toBe(PR);
    expect(reading.call).toBeUndefined();
    expect(answerBytes(reading)).toBeLessThanOrEqual(
      ANSWER_BUDGETS.claimReading.bytes!,
    );
  });

  it("keeps a nested reading within ANSWER_BUDGETS.claimReading even when a leg fails", async () => {
    process.env.PREVIEW_DEPLOYS = DEPLOY_WITH_READING;
    const repo = repoWith(plan());
    const prs = new FakePullRequests();
    const dispatch = new FakePreviewDispatch();
    const details = new FakePullRequestDetails();
    details.set(PR, { mergeCommitSha: "a".repeat(40) });
    const failingFetch: typeof fetch = (async () => {
      throw new Error("x".repeat(2000));
    }) as typeof fetch;
    const app = appOver(repo, prs, dispatch, details, failingFetch);
    prs.set(PR, { headSha: "1".repeat(40) });
    await call(app, "task_open", { nodeId: "P1-N002", step: "execute" });
    await call(app, "task_close", {
      taskId: "T001",
      status: "closed",
      summary: "Built.",
      pr: PR,
    });
    const opened = await call(app, "task_open", {
      nodeId: "P1-N003",
      step: "verify",
    });
    expect(opened.isError).toBeFalsy();
    const preview = opened.structuredContent!.preview as Array<
      Record<string, unknown>
    >;
    const reading = preview[0]!.reading as Record<string, unknown>;
    expect(reading.reason).toBeDefined();
    expect(answerBytes(reading)).toBeLessThanOrEqual(
      ANSWER_BUDGETS.claimReading.bytes!,
    );
  });

  it("answers no reading field when the repository's item has no reading configured", async () => {
    process.env.PREVIEW_DEPLOYS = DEPLOY; // three fields, no pair
    const repo = repoWith(plan());
    const prs = new FakePullRequests();
    const dispatch = new FakePreviewDispatch();
    const app = await executed(repo, prs, dispatch);
    const opened = await call(app, "task_open", {
      nodeId: "P1-N003",
      step: "verify",
    });
    expect(opened.isError).toBeFalsy();
    const preview = opened.structuredContent!.preview as Array<
      Record<string, unknown>
    >;
    expect(preview[0]!.dispatched).toBe(true);
    expect(preview[0]!.reading).toBeUndefined();
  });

  it("never carries the reading's token", async () => {
    process.env.PREVIEW_DEPLOYS = DEPLOY_WITH_READING;
    const repo = repoWith(plan());
    const prs = new FakePullRequests();
    const dispatch = new FakePreviewDispatch();
    const app = appOver(
      repo,
      prs,
      dispatch,
      new FakePullRequestDetails(),
      readingFetch(),
    );
    await call(app, "task_open", { nodeId: "P1-N002", step: "execute" });
    await call(app, "task_close", {
      taskId: "T001",
      status: "closed",
      summary: "Built.",
      pr: PR,
    });
    const opened = await call(app, "task_open", {
      nodeId: "P1-N003",
      step: "verify",
    });
    expect(JSON.stringify(opened)).not.toContain(PREVIEW_TOKEN);
  });
});
