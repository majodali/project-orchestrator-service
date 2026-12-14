import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../src/httpApp.js";
import { checkState } from "../src/model/check.js";
import { journalPathFor, StateStore } from "../src/model/store.js";
import type { State } from "../src/model/schema.js";
import { node, stateJson } from "./support/states.js";
import {
  FAKE_MCP_TOKEN,
  FakePullRequests,
  FakeRepository,
  NOW,
  SHA_A,
  viewEnv,
} from "./support/view.js";

/**
 * A criterion's `test` (docs/specs/p5-n128-test-result-on-a-criterion.md,
 * criteria 1 and 2): the field's own bounds, and that the three writes
 * (`plan`/`specify` close, `node_add`, `node_update`) and the three
 * reads (`plan_read`, `task_open`, `task_next`) each carry it, within
 * the node's own record, with no code of their own — they reuse
 * `nodeSchema.shape.criteria` already.
 */

function plan(): State {
  return {
    schema: 0,
    project: "majodali/project-orchestrator",
    nodes: [
      node({ id: "P1-N001", title: "A line of work", stage: "broken-down" }),
      node({
        id: "P1-N002",
        title: "A node offering plan",
        stage: "identified",
        parent: "P1-N001",
      }),
      node({
        id: "P1-N003",
        title: "A node offering specify",
        stage: "planned",
        parent: "P1-N001",
      }),
      node({
        id: "P1-N004",
        title: "A node offering execute",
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
  repo.setFile(SHA_A, journalPathFor(NOW), "");
  return repo;
}

function appOver(repo: FakeRepository, pullRequests = new FakePullRequests()) {
  const store = new StateStore({ reader: repo, writer: repo, now: () => NOW });
  return createApp({ state: { store, now: () => NOW, pullRequests } });
}

const GUARDED = new Set(["node_update", "node_add", "node_remove"]);
const AS_OWNER = "the owner dictated this change";

function withAuthority(
  name: string,
  args: Record<string, unknown>,
): Record<string, unknown> {
  if (!GUARDED.has(name) || "task" in args || "ownerInstruction" in args) {
    return args;
  }
  return { ...args, ownerInstruction: AS_OWNER };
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
      params: { name, arguments: withAuthority(name, withTaken(name, args)) },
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
  delete process.env.MCP_PROJECT;
});

describe("the field's bounds (The field)", () => {
  it("accepts a 200-character test name", () => {
    const state: State = {
      ...plan(),
      nodes: plan().nodes.map((n) =>
        n.id === "P1-N004"
          ? {
              ...n,
              criteria: [{ id: "1", text: "It works.", test: "x".repeat(200) }],
            }
          : n,
      ),
    };
    const { state: parsed, findings } = checkState(state);
    expect(parsed).not.toBeNull();
    expect(findings.filter((f) => f.severity === "violation")).toHaveLength(0);
  });

  it("refuses a 201-character test name at the schema", () => {
    const state = {
      ...plan(),
      nodes: plan().nodes.map((n) =>
        n.id === "P1-N004"
          ? {
              ...n,
              criteria: [{ id: "1", text: "It works.", test: "x".repeat(201) }],
            }
          : n,
      ),
    };
    expect(checkState(state).state).toBeNull();
  });

  it("validates with no test key at all, and absent reads as absent", () => {
    const state: State = {
      ...plan(),
      nodes: plan().nodes.map((n) =>
        n.id === "P1-N004"
          ? { ...n, criteria: [{ id: "1", text: "It works." }] }
          : n,
      ),
    };
    const { state: parsed, findings } = checkState(state);
    expect(parsed).not.toBeNull();
    expect(
      parsed!.nodes.find((n) => n.id === "P1-N004")!.criteria![0]!.test,
    ).toBeUndefined();
    expect(findings.filter((f) => f.severity === "violation")).toHaveLength(0);
  });
});

describe("node_add and node_update write test (criterion 2)", () => {
  it("node_add sets a criterion's test", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const added = await call(app, "node_add", {
      parentId: "P1-N001",
      title: "A new node",
      outcome: "It exists.",
      criteria: [{ id: "1", text: "It works.", test: "it works" }],
    });
    expect(added.isError).toBeUndefined();
    const id = added.structuredContent!.nodeId as string;
    expect(stateAtHead(repo).nodes.find((n) => n.id === id)!.criteria).toEqual([
      { id: "1", text: "It works.", test: "it works" },
    ]);
  });

  it("node_update sets a criterion's test", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const set = await call(app, "node_update", {
      nodeId: "P1-N004",
      reason: "give it a test",
      criteria: [{ id: "1", text: "It works.", test: "it works" }],
    });
    expect(set.isError).toBeUndefined();
    expect(
      stateAtHead(repo).nodes.find((n) => n.id === "P1-N004")!.criteria,
    ).toEqual([{ id: "1", text: "It works.", test: "it works" }]);
  });
});

describe("task_close: a plan or specify step delivers test (The field)", () => {
  it("a plan step closing closed delivers a criterion's test", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    await call(app, "task_open", { nodeId: "P1-N002", step: "plan" });
    const closed = await call(app, "task_close", {
      taskId: "T001",
      status: "closed",
      summary: "Planned it, with a test.",
      outcome: "It exists and works.",
      criteria: [{ id: "1", text: "It works.", test: "it works" }],
    });
    expect(closed.isError).toBeUndefined();
    expect(
      stateAtHead(repo).nodes.find((n) => n.id === "P1-N002"),
    ).toMatchObject({
      criteria: [{ id: "1", text: "It works.", test: "it works" }],
    });
  });

  it("a specify step closing closed delivers a criterion's test", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    await call(app, "task_open", { nodeId: "P1-N003", step: "specify" });
    const closed = await call(app, "task_close", {
      taskId: "T001",
      status: "closed",
      summary: "Specified it, with a test.",
      next: "execute",
      branch: "a-branch",
      criteria: [{ id: "1", text: "It works.", test: "it works" }],
    });
    expect(closed.isError).toBeUndefined();
    expect(
      stateAtHead(repo).nodes.find((n) => n.id === "P1-N003")!.criteria,
    ).toEqual([{ id: "1", text: "It works.", test: "it works" }]);
  });
});

describe("the three reads answer it within the node's own record (criterion 2)", () => {
  it("plan_read, task_open and task_next each answer the criterion's test", async () => {
    const state: State = {
      ...plan(),
      nodes: plan().nodes.map((n) =>
        n.id === "P1-N004"
          ? {
              ...n,
              criteria: [{ id: "1", text: "It works.", test: "it works" }],
            }
          : n,
      ),
    };
    const repo = repoWith(state);
    const app = appOver(repo);

    const read = await call(app, "plan_read", { node: "P1-N004" });
    expect(read.isError).toBeUndefined();
    const readNode = read.structuredContent!.node as { criteria: unknown };
    expect(readNode.criteria).toEqual([
      { id: "1", text: "It works.", test: "it works" },
    ]);

    const next = await call(app, "task_next", { role: "implementer" });
    expect(next.isError).toBeUndefined();
    const nextNode = (
      next.structuredContent!.next as { node: { criteria: unknown } }
    ).node;
    expect(nextNode.criteria).toEqual([
      { id: "1", text: "It works.", test: "it works" },
    ]);

    const opened = await call(app, "task_open", {
      nodeId: "P1-N004",
      step: "execute",
    });
    expect(opened.isError).toBeUndefined();
    const openedNode = opened.structuredContent!.node as { criteria: unknown };
    expect(openedNode.criteria).toEqual([
      { id: "1", text: "It works.", test: "it works" },
    ]);
  });
});
