import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../src/httpApp.js";
import type { FireRuntime } from "../src/fire/run.js";
import { journalPathFor, StateStore } from "../src/model/store.js";
import type { State } from "../src/model/schema.js";
import { node, stateJson, task } from "./support/states.js";
import {
  FAKE_MCP_TOKEN,
  FakePullRequests,
  FakeRepository,
  FakeToolRun,
  NOW,
  OWNER,
  REPO,
  SHA_A,
  validCookie,
  viewEnv,
} from "./support/view.js";

/**
 * The after-merge tool point is dispatched at each of the four merges
 * the service makes (P6-N007, child A4, docs/specs/
 * p6-n007-tool-points-in-the-service.md, Criteria of child A4,
 * criterion 1): `node_update`, `task_close`, `decision_close` and the
 * view's accept. `test/toolRunAfterMergeDispatch.test.ts` and
 * `test/fireAfterMergeToolCheck.test.ts` are the dispatch and the
 * lazy read as units; this file drives each real seam through
 * `createApp`, with a `FakeToolRun` in place of a GitHub call, so a
 * wiring mistake at any one of the four would fail here.
 */

const ORIGINAL_ENV = { ...process.env };
const SERVICE_REPO = "majodali/project-orchestrator-service";

function repoWith(state: State): FakeRepository {
  const repo = new FakeRepository();
  repo.heads.set("main", SHA_A);
  repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
  repo.setFile(SHA_A, journalPathFor(NOW), "");
  return repo;
}

function appOver(
  repo: FakeRepository,
  pullRequests: FakePullRequests,
  toolRun: FakeToolRun,
) {
  const store = new StateStore({ reader: repo, writer: repo, now: () => NOW });
  return createApp({ state: { store, now: () => NOW, pullRequests, toolRun } });
}

/** A minimal `FireRuntime` whose `getToolRun` answers `toolRun`: the
 * view's own after-merge dispatch resolves its GitHub client through
 * `fireRuntimeFn`, never `options.toolRun` (that field serves only
 * the `/mcp` seams, `src/stateTools.ts`). `settingsReader` reads no
 * `orchestration/orchestrator.json`, so the fire check itself (run
 * right after, on the same write) finds nothing configured and calls
 * `fire` on nothing. */
function fireRuntimeWith(
  repo: FakeRepository,
  toolRun: FakeToolRun,
): FireRuntime {
  return {
    settingsReader: repo,
    getToken: async () => "fake-token",
    fire: async () => {
      throw new Error("not used by this test");
    },
    now: () => NOW,
    getToolRun: () => toolRun,
  };
}

function appOverView(
  repo: FakeRepository,
  pullRequests: FakePullRequests,
  toolRun: FakeToolRun,
) {
  const store = new StateStore({ reader: repo, writer: repo, now: () => NOW });
  return createApp({
    state: { store, now: () => NOW, pullRequests, toolRun },
    view: {
      reader: repo,
      store,
      pullRequests,
      now: () => NOW,
      fire: fireRuntimeWith(repo, toolRun),
    },
  });
}

function postView(
  app: ReturnType<typeof createApp>,
  path: string,
  fields: Record<string, string>,
) {
  return app.request(path, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Cookie: validCookie(),
    },
    body: new URLSearchParams(fields).toString(),
  });
}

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
  const res = await app.request(`/mcp/${OWNER}/${REPO}`, {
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

describe("the four merge seams dispatch a node's afterMerge tools (criterion 1)", () => {
  it("node_update: a direct done move under the owner's instruction", async () => {
    const pr = `${SERVICE_REPO}#1`;
    const headSha = "e".repeat(40);
    const state: State = {
      schema: 0,
      project: "majodali/project-orchestrator",
      nodes: [
        node({
          id: "P1-N001",
          title: "The line of work",
          stage: "broken-down",
        }),
        node({
          id: "P1-N002",
          title: "A node moved done directly by the owner",
          stage: "specified",
          parent: "P1-N001",
          repository: SERVICE_REPO,
          tools: { afterMerge: ["deploy.yml"] },
        }),
      ],
      tasks: [
        task({
          id: "T001",
          node: "P1-N002",
          step: "execute",
          pr,
          ref: headSha,
        }),
      ],
      decisions: [],
    };
    const repo = repoWith(state);
    const pullRequests = new FakePullRequests();
    pullRequests.set(pr, { headSha });
    const toolRun = new FakeToolRun();
    const app = appOver(repo, pullRequests, toolRun);

    const closed = await call(app, "node_update", {
      nodeId: "P1-N002",
      reason: "the owner finishes it directly",
      stage: "done",
      ownerInstruction: "mark P1-N002 done",
    });
    expect(closed.isError).toBeUndefined();
    expect(pullRequests.merges).toEqual([pr]);
    expect(stateAtHead(repo).nodes.find((n) => n.id === "P1-N002")!.stage).toBe(
      "done",
    );

    expect(toolRun.dispatches).toHaveLength(1);
    expect(toolRun.dispatches[0]).toMatchObject({
      owner: "majodali",
      repo: "project-orchestrator-service",
      workflowFile: "deploy.yml",
    });
    const input = JSON.parse(toolRun.dispatches[0]!.toolInputText) as Record<
      string,
      unknown
    >;
    expect(input.point).toBe("afterMerge");
    expect(input.node).toBe("P1-N002");
    expect(input.repository).toBe(SERVICE_REPO);
  });

  it("task_close: a verify close that merges directly, on-green", async () => {
    const pr = `${SERVICE_REPO}#2`;
    const state: State = {
      schema: 0,
      project: "majodali/project-orchestrator",
      nodes: [
        node({
          id: "P1-N001",
          title: "The line of work",
          stage: "broken-down",
        }),
        node({
          id: "P1-N002",
          title: "A node verified and merged by its own close",
          stage: "specified",
          parent: "P1-N001",
          repository: SERVICE_REPO,
          tools: { afterMerge: ["deploy.yml"] },
        }),
      ],
      tasks: [],
      decisions: [],
    };
    const repo = repoWith(state);
    const pullRequests = new FakePullRequests();
    const toolRun = new FakeToolRun();
    const app = appOver(repo, pullRequests, toolRun);

    const opened = await call(app, "task_open", {
      nodeId: "P1-N002",
      step: "execute",
    });
    const execTaskId = opened.structuredContent!.taskId as string;
    await call(app, "task_close", {
      taskId: execTaskId,
      status: "closed",
      summary: "Built the part.",
      pr,
    });
    const checkId = stateAtHead(repo).nodes.find(
      (n) => n.parent === "P1-N002" && n.kind === "check",
    )!.id;
    const openedVerify = await call(app, "task_open", {
      nodeId: checkId,
      step: "verify",
    });
    const verifyTaskId = openedVerify.structuredContent!.taskId as string;
    const closedVerify = await call(app, "task_close", {
      taskId: verifyTaskId,
      status: "closed",
      summary: "Meets its outcome.",
      report: "Checked every criterion by hand: it meets its outcome.",
    });
    expect(closedVerify.isError).toBeUndefined();
    expect(pullRequests.merges).toEqual([pr]);
    expect(stateAtHead(repo).nodes.find((n) => n.id === "P1-N002")!.stage).toBe(
      "done",
    );

    expect(toolRun.dispatches).toHaveLength(1);
    expect(toolRun.dispatches[0]).toMatchObject({
      owner: "majodali",
      repo: "project-orchestrator-service",
      workflowFile: "deploy.yml",
    });
  });

  it("decision_close: finishing the deferred close of the last parked decision", async () => {
    const pr = `${SERVICE_REPO}#3`;
    const state: State = {
      schema: 0,
      project: "majodali/project-orchestrator",
      nodes: [
        node({
          id: "P1-N001",
          title: "The line of work",
          stage: "broken-down",
        }),
        node({
          id: "P1-N002",
          title: "A node held by one parked decision",
          stage: "specified",
          parent: "P1-N001",
          repository: SERVICE_REPO,
          tools: { afterMerge: ["deploy.yml"] },
        }),
      ],
      tasks: [],
      decisions: [],
    };
    const repo = repoWith(state);
    const pullRequests = new FakePullRequests();
    const toolRun = new FakeToolRun();
    const app = appOver(repo, pullRequests, toolRun);

    const opened = await call(app, "task_open", {
      nodeId: "P1-N002",
      step: "execute",
    });
    const execTaskId = opened.structuredContent!.taskId as string;
    await call(app, "task_close", {
      taskId: execTaskId,
      status: "closed",
      summary: "Built the part.",
      pr,
      asks: [{ question: "Keep this bit?", default: "yes", parked: true }],
    });
    const checkId = stateAtHead(repo).nodes.find(
      (n) => n.parent === "P1-N002" && n.kind === "check",
    )!.id;
    const openedVerify = await call(app, "task_open", {
      nodeId: checkId,
      step: "verify",
    });
    const verifyTaskId = openedVerify.structuredContent!.taskId as string;
    await call(app, "task_close", {
      taskId: verifyTaskId,
      status: "closed",
      summary: "Meets its outcome.",
      report: "Checked every criterion by hand: it meets its outcome.",
    });
    expect(pullRequests.merges).toEqual([]); // deferred: the parked decision stands

    const parkedId = stateAtHead(repo).decisions.find(
      (d) => d.node === "P1-N002" && d.parked === true,
    )!.id;
    const closed = await call(app, "decision_close", {
      decisionId: parkedId,
      chosen: "yes",
      ownerInstruction: "answer the parked decision",
    });
    expect(closed.isError).toBeUndefined();
    expect(pullRequests.merges).toEqual([pr]);
    expect(stateAtHead(repo).nodes.find((n) => n.id === "P1-N002")!.stage).toBe(
      "done",
    );

    expect(toolRun.dispatches).toHaveLength(1);
    expect(toolRun.dispatches[0]).toMatchObject({
      owner: "majodali",
      repo: "project-orchestrator-service",
      workflowFile: "deploy.yml",
    });
  });

  it("the view's accept: an owner-approves node finished by the accept-review action", async () => {
    const pr = `${SERVICE_REPO}#4`;
    const state: State = {
      schema: 0,
      project: "majodali/project-orchestrator",
      nodes: [
        node({
          id: "P1-N001",
          title: "The line of work",
          stage: "broken-down",
        }),
        node({
          id: "P1-N002",
          title: "An owner-approves node, accepted in the view",
          stage: "specified",
          parent: "P1-N001",
          repository: SERVICE_REPO,
          mergeRule: "owner-approves",
          tools: { afterMerge: ["deploy.yml"] },
        }),
      ],
      tasks: [],
      decisions: [],
    };
    const repo = repoWith(state);
    const pullRequests = new FakePullRequests();
    const toolRun = new FakeToolRun();
    const app = appOverView(repo, pullRequests, toolRun);

    const opened = await call(app, "task_open", {
      nodeId: "P1-N002",
      step: "execute",
    });
    const execTaskId = opened.structuredContent!.taskId as string;
    await call(app, "task_close", {
      taskId: execTaskId,
      status: "closed",
      summary: "Built the part.",
      pr,
    });
    const checkId = stateAtHead(repo).nodes.find(
      (n) => n.parent === "P1-N002" && n.kind === "check",
    )!.id;
    const openedVerify = await call(app, "task_open", {
      nodeId: checkId,
      step: "verify",
    });
    const verifyTaskId = openedVerify.structuredContent!.taskId as string;
    await call(app, "task_close", {
      taskId: verifyTaskId,
      status: "closed",
      summary: "Meets its outcome.",
      report: "Checked every criterion by hand: it meets its outcome.",
    });
    expect(pullRequests.merges).toEqual([]); // owner-approves: deferred to the accept

    const res = await postView(
      app,
      `/view/${OWNER}/${REPO}/node/P1-N002/action`,
      { action: "accept-review", note: "" },
    );
    expect(res.status).toBe(200);
    expect(pullRequests.merges).toEqual([pr]);
    expect(stateAtHead(repo).nodes.find((n) => n.id === "P1-N002")!.stage).toBe(
      "done",
    );

    expect(toolRun.dispatches).toHaveLength(1);
    expect(toolRun.dispatches[0]).toMatchObject({
      owner: "majodali",
      repo: "project-orchestrator-service",
      workflowFile: "deploy.yml",
    });
  });
});
