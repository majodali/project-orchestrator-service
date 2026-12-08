import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../src/httpApp.js";
import { checkState } from "../src/model/check.js";
import { valueOf } from "../src/model/loop.js";
import { updateNode } from "../src/model/mutations.js";
import { journalPathFor, StateStore } from "../src/model/store.js";
import type { Node, State } from "../src/model/schema.js";
import { node, stateJson, task } from "./support/states.js";
import {
  FAKE_MCP_TOKEN,
  FakePullRequests,
  FakeRepository,
  NOW,
  SHA_A,
  validCookie,
  viewEnv,
} from "./support/view.js";

/**
 * A node's `complexity` and the `value` it delivered (P5-N121, child
 * 1): the planner's estimate, frozen past `specified` for a session's
 * write but never for the owner's (D662); the owner's rating, barred
 * from a session under a task, offered only while `verifying` or
 * `done`; the inheritance walk; and that neither joins the node's
 * scope.
 */

const ORIGINAL_ENV = { ...process.env };
const SERVICE_REPO = "majodali/project-orchestrator-service";

function plan(): State {
  return {
    schema: 0,
    project: "majodali/project-orchestrator",
    nodes: [
      node({ id: "P1-N001", title: "A line of work", stage: "broken-down" }),
      node({
        id: "P1-N002",
        title: "A node at specified, in the service",
        stage: "specified",
        parent: "P1-N001",
        repository: SERVICE_REPO,
      }),
      node({
        id: "P1-N003",
        title: "A node executing, in the service",
        stage: "executing",
        parent: "P1-N001",
        repository: SERVICE_REPO,
      }),
      node({
        id: "P1-N004",
        title: "A node verifying",
        stage: "verifying",
        parent: "P1-N001",
      }),
      node({
        id: "P1-N007",
        kind: "check",
        title: "Verification of A node verifying",
        stage: "specified",
        parent: "P1-N004",
      }),
      node({
        id: "P1-N005",
        title: "A node already rated, the ancestor",
        stage: "done",
        parent: "P1-N001",
        value: {
          level: 4,
          basis: "estimate",
          at: "2026-12-01T00:00:00Z",
          by: "owner",
        },
      }),
      node({
        id: "P1-N006",
        title: "A child of the rated ancestor, unrated itself",
        stage: "done",
        parent: "P1-N005",
      }),
      node({
        id: "P1-N008",
        title: "A node offering specify, in the service",
        stage: "planned",
        parent: "P1-N001",
        repository: SERVICE_REPO,
      }),
    ],
    tasks: [
      task({
        id: "T001",
        node: "P1-N003",
        step: "execute",
        status: "open",
        closed: null,
        ref: null,
        summary: null,
      }),
    ],
    decisions: [],
  };
}

function repoWith(state: State): FakeRepository {
  const repo = new FakeRepository();
  repo.heads.set("main", SHA_A);
  repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
  repo.setFile(SHA_A, journalPathFor(NOW), "");
  return repo;
}

function appOver(repo: FakeRepository, pullRequests = new FakePullRequests()) {
  const store = new StateStore({ reader: repo, writer: repo, now: () => NOW });
  return createApp({
    state: { store, now: () => NOW, pullRequests },
    view: { reader: repo, store, pullRequests, now: () => NOW },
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

describe("a level outside 1 to 5 (P5-N121, criterion 3)", () => {
  it("refuses a complexity level outside 1 to 5, naming the scale and the page", () => {
    const state = plan();
    (state.nodes.find((n) => n.id === "P1-N002") as Node).complexity = {
      level: 6,
      basis: "estimate",
      at: "2026-12-08T00:00:00Z",
      by: "T001",
    };
    const { findings } = checkState(state);
    const message = findings.map((f) => f.message).join("\n");
    expect(message).toContain("1 to 5");
    expect(message).toContain("docs/process/state-model.md");
  });
});

describe("complexity: estimated by the planner, before the work (P5-N121, criteria 1, 4)", () => {
  it("is written by node_update under a task while identified, planned or specified", () => {
    const state = plan();
    const applied = updateNode(
      state,
      {
        nodeId: "P1-N002",
        reason: "the planner estimated it",
        complexity: { level: 3, basis: "estimate" },
        task: "T900",
      },
      "2026-12-08",
      "2026-12-08T00:00:00Z",
    );
    const n = state.nodes.find((x) => x.id === "P1-N002")!;
    expect(n.complexity).toEqual({
      level: 3,
      basis: "estimate",
      at: "2026-12-08T00:00:00Z",
      by: "T900",
    });
    expect(applied.changes.join(";")).toContain("complexity 3");
  });

  it("refuses a write under a task once the node has left specified, naming the stage", () => {
    const state = plan();
    expect(() =>
      updateNode(
        state,
        {
          nodeId: "P1-N003",
          reason: "a late attempt to raise it",
          complexity: { level: 5, basis: "estimate" },
          task: "T001",
        },
        "2026-12-08",
        "2026-12-08T00:00:00Z",
      ),
    ).toThrow(/executing/);
  });

  it("never refuses the owner's own write (no task), past specified (D662)", () => {
    const state = plan();
    const applied = updateNode(
      state,
      {
        nodeId: "P1-N003",
        reason: "the owner corrects it",
        complexity: { level: 2, basis: "estimate" },
        ownerInstruction: "set the complexity to 2",
      },
      "2026-12-08",
      "2026-12-08T00:00:00Z",
    );
    const n = state.nodes.find((x) => x.id === "P1-N003")!;
    expect(n.complexity).toEqual({
      level: 2,
      basis: "estimate",
      at: "2026-12-08T00:00:00Z",
      by: "owner",
    });
    expect(applied.changes.join(";")).toContain("complexity 2");
  });

  it("is applied at a specify step's closed close, beside criteria", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const opened = await call(app, "task_open", {
      nodeId: "P1-N008",
      step: "specify",
      role: "planner",
      summary: "Specify it.",
      taken: "assistant",
    });
    const taskId = opened.structuredContent!.taskId as string;
    const closed = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Specified, with a complexity estimate.",
      next: "execute",
      complexity: { level: 4, basis: "estimate" },
    });
    expect(closed.isError).toBeUndefined();
    const s = stateAtHead(repo);
    const n = s.nodes.find((x) => x.id === "P1-N008")!;
    expect(n.complexity).toEqual({
      level: 4,
      basis: "estimate",
      at: NOW.toISOString().replace(/\.\d{3}Z$/, "Z"),
      by: "T002",
    });
  });
});

describe("value: the owner's, and inherited down (P5-N121, criteria 2, 5, 7)", () => {
  it("refuses a session's write under a task, naming who may write it", () => {
    const state = plan();
    expect(() =>
      updateNode(
        state,
        {
          nodeId: "P1-N003",
          reason: "a session tries to rate its own work",
          value: { level: 5, basis: "estimate" },
          task: "T001",
        },
        "2026-12-08",
        "2026-12-08T00:00:00Z",
      ),
    ).toThrow(/owner/);
  });

  it("refuses the owner's own write while the node is not verifying or done", () => {
    const state = plan();
    expect(() =>
      updateNode(
        state,
        {
          nodeId: "P1-N002",
          reason: "the owner tries to rate it early",
          value: { level: 3, basis: "estimate" },
          ownerInstruction: "rate it 3",
        },
        "2026-12-08",
        "2026-12-08T00:00:00Z",
      ),
    ).toThrow(/specified/);
  });

  it("accepts the owner's write while verifying, with no task", () => {
    const state = plan();
    const applied = updateNode(
      state,
      {
        nodeId: "P1-N004",
        reason: "the owner rates it",
        value: { level: 5, basis: "estimate" },
        ownerInstruction: "rate it 5",
      },
      "2026-12-08",
      "2026-12-08T00:00:00Z",
    );
    const n = state.nodes.find((x) => x.id === "P1-N004")!;
    expect(n.value).toEqual({
      level: 5,
      basis: "estimate",
      at: "2026-12-08T00:00:00Z",
      by: "owner",
    });
    expect(applied.changes.join(";")).toContain("value 5");
  });

  it("reads a node's own value over its ancestor's", () => {
    const state = plan();
    const byId = new Map(state.nodes.map((n) => [n.id, n]));
    const reading = valueOf(byId.get("P1-N005")!, byId);
    expect(reading).toEqual({ level: 4, basis: "estimate", source: "own" });
  });

  it("inherits the nearest ancestor's value, naming it, when the node has none of its own", () => {
    const state = plan();
    const byId = new Map(state.nodes.map((n) => [n.id, n]));
    const reading = valueOf(byId.get("P1-N006")!, byId);
    expect(reading).toEqual({
      level: 4,
      basis: "estimate",
      source: "inherited",
      ancestor: "P1-N005",
    });
  });

  it("reads null — unrated — for a node with no value and no rated ancestor", () => {
    const state = plan();
    const byId = new Map(state.nodes.map((n) => [n.id, n]));
    expect(valueOf(byId.get("P1-N003")!, byId)).toBeNull();
  });
});

describe("the owner's one-click rating, through the view (P5-N121, criterion 6)", () => {
  async function post(
    app: ReturnType<typeof createApp>,
    path: string,
    fields: Record<string, string>,
  ) {
    const body = new URLSearchParams(fields).toString();
    const res = await app.request(path, {
      method: "POST",
      headers: {
        Cookie: validCookie(),
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body,
    });
    return { res, html: await res.text() };
  }

  it("is offered — and succeeds — only while verifying or done, writing no state-written kind", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const { res } = await post(
      app,
      `/view/majodali/project-orchestrator/node/P1-N004/value`,
      { level: "3" },
    );
    expect(res.status).toBe(200);
    const s = stateAtHead(repo);
    const n = s.nodes.find((x) => x.id === "P1-N004")!;
    expect(n.value?.level).toBe(3);
    expect(n.value?.by).toBe("owner");
    const journal = repo.files
      .get(repo.heads.get("main")!)!
      .get(journalPathFor(NOW))!;
    expect(journal).not.toContain('"kind"');
  });

  it("refuses an out-of-range level before writing anything", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const { res } = await post(
      app,
      `/view/majodali/project-orchestrator/node/P1-N004/value`,
      { level: "9" },
    );
    expect(res.status).toBe(400);
    expect(repo.commits).toHaveLength(0);
  });
});
