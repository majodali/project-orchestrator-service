import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../src/httpApp.js";
import { checkState } from "../src/model/check.js";
import { effectiveTools, parseToolsSettings } from "../src/model/loop.js";
import { journalPathFor, StateStore } from "../src/model/store.js";
import { toolNameProblem, toolsSchema } from "../src/model/schema.js";
import type { State } from "../src/model/schema.js";
import { node, stateJson } from "./support/states.js";
import {
  FAKE_MCP_TOKEN,
  FakePullRequests,
  FakeRepository,
  FakeToolRun,
  NOW,
  SHA_A,
  viewEnv,
} from "./support/view.js";

/**
 * A node's custom tools and their resolution (P6-N007, child A1,
 * docs/specs/p6-n007-tool-points-in-the-service.md, Criteria of child
 * A1): the `tools` field, the project default in
 * `orchestration/orchestrator.json`, and `effectiveTools`, the one
 * function every later seam (A2, A3, A4) will call. The dispatch, the
 * run lookup and the journal line are those children's own.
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
        title: "A node offering specify, in the service",
        stage: "planned",
        parent: "P1-N001",
        repository: SERVICE_REPO,
      }),
      node({
        id: "P1-N003",
        title: "A node offering execute, with tools already set",
        stage: "specified",
        parent: "P1-N001",
        repository: SERVICE_REPO,
        tools: { beforeClose: ["ci.yml"] },
      }),
      node({
        id: "P1-N004",
        title: "A node offering execute, with no tools",
        stage: "specified",
        parent: "P1-N001",
        repository: SERVICE_REPO,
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

function appOver(repo: FakeRepository) {
  const store = new StateStore({ reader: repo, writer: repo, now: () => NOW });
  return createApp({
    state: {
      store,
      now: () => NOW,
      pullRequests: new FakePullRequests(),
      // The dispatch, the run lookup and the journal line are A2's
      // own (test/toolRunOnExecuteClose.test.ts): a passing fake here
      // keeps this file's execute closes going through exactly as
      // they did before that node, for a node whose `tools` this file
      // sets.
      toolRun: new FakeToolRun(),
    },
  });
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

async function openStep(
  app: ReturnType<typeof createApp>,
  nodeId: string,
  step: "execute" | "verify" | "specify",
): Promise<string> {
  const opened = await call(app, "task_open", {
    nodeId,
    step,
    summary: "Work on it.",
  });
  expect(opened.isError).toBeUndefined();
  return opened.structuredContent!.taskId as string;
}

beforeEach(() => viewEnv());
afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

describe("the tools schema (criterion 1)", () => {
  it("refuses a name carrying a path separator, naming the name and the pattern", () => {
    const problem = toolNameProblem(".github/ci.yml");
    expect(problem).toContain(".github/ci.yml");
    expect(problem).toContain("ya?ml");
  });

  it("refuses a name with no .yml or .yaml extension", () => {
    expect(toolNameProblem("ci")).not.toBeNull();
  });

  it("accepts a well-formed name, .yml or .yaml", () => {
    expect(toolNameProblem("ci.yml")).toBeNull();
    expect(toolNameProblem("check_release-v2.yaml")).toBeNull();
  });

  it("accepts a well-formed tools object, each point 0 to 5 names", () => {
    const result = toolsSchema.safeParse({
      beforeClose: ["ci.yml"],
      atVerify: [],
      afterMerge: ["deploy.yaml", "notify.yml"],
    });
    expect(result.success).toBe(true);
  });

  it("refuses a point over 5 names, and a name over 100 characters", () => {
    expect(
      toolsSchema.safeParse({
        beforeClose: Array.from({ length: 6 }, (_, i) => `a${i}.yml`),
      }).success,
    ).toBe(false);
    expect(
      toolsSchema.safeParse({
        beforeClose: [`${"a".repeat(97)}.yml`],
      }).success,
    ).toBe(false);
  });

  it("refuses a key outside the three points", () => {
    expect(toolsSchema.safeParse({ atStart: ["ci.yml"] }).success).toBe(false);
  });

  it("reads absent as null: a node with no tools validates, and a point left absent is unnamed", () => {
    const state = plan();
    expect(
      checkState(state).findings.filter((f) => f.severity === "violation"),
    ).toHaveLength(0);
    const n = state.nodes.find((x) => x.id === "P1-N004")!;
    expect(n.tools).toBeUndefined();
    const withTools = state.nodes.find((x) => x.id === "P1-N003")!;
    expect(withTools.tools!.atVerify).toBeUndefined();
  });
});

describe("a node's tools field (criterion 2)", () => {
  it("node_add takes tools", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const added = await call(app, "node_add", {
      parentId: "P1-N001",
      title: "A new node",
      outcome: "It exists.",
      tools: { beforeClose: ["ci.yml"] },
    });
    expect(added.isError).toBeUndefined();
    const id = added.structuredContent!.nodeId as string;
    expect(stateAtHead(repo).nodes.find((n) => n.id === id)!.tools).toEqual({
      beforeClose: ["ci.yml"],
    });
  });

  it("node_update sets and clears a node's tools", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const set = await call(app, "node_update", {
      nodeId: "P1-N004",
      reason: "give it a before-close tool",
      tools: { beforeClose: ["ci.yml"] },
    });
    expect(set.isError).toBeUndefined();
    expect(
      stateAtHead(repo).nodes.find((n) => n.id === "P1-N004")!.tools,
    ).toEqual({ beforeClose: ["ci.yml"] });
    const cleared = await call(app, "node_update", {
      nodeId: "P1-N004",
      reason: "clear it",
      tools: null,
    });
    expect(cleared.isError).toBeUndefined();
    expect(
      stateAtHead(repo).nodes.find((n) => n.id === "P1-N004")!.tools ?? null,
    ).toBeNull();
  });

  it("task_close on a specify step takes tools, alongside fence, docs and next", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const taskId = await openStep(app, "P1-N002", "specify");
    const closed = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Specified it, with a before-close tool.",
      next: "execute",
      tools: { beforeClose: ["ci.yml"] },
      branch: "a-branch",
    });
    expect(closed.isError).toBeUndefined();
    expect(
      stateAtHead(repo).nodes.find((n) => n.id === "P1-N002")!.tools,
    ).toEqual({ beforeClose: ["ci.yml"] });
  });

  it("leaves the node without tools when none is given at the specify close", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const taskId = await openStep(app, "P1-N002", "specify");
    const closed = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Specified it, no tools yet.",
      next: "execute",
      branch: "a-branch",
    });
    expect(closed.isError).toBeUndefined();
    expect(
      stateAtHead(repo).nodes.find((n) => n.id === "P1-N002")!.tools ?? null,
    ).toBeNull();
  });
});

describe("the write refusals while a worker holds the node (criterion 4)", () => {
  it("node_update refuses tools while an open execute task stands on the node, naming it", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const taskId = await openStep(app, "P1-N003", "execute");
    const refused = await call(app, "node_update", {
      nodeId: "P1-N003",
      reason: "try to widen the tools mid-execute",
      tools: { beforeClose: ["ci.yml", "extra.yml"] },
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain(taskId);
    expect(refused.content[0]!.text).toContain(
      "not the worker's or the reviewer's to change",
    );
    expect(
      stateAtHead(repo).nodes.find((n) => n.id === "P1-N003")!.tools,
    ).toEqual({ beforeClose: ["ci.yml"] });
  });

  it("node_update refuses tools while an open verify task stands on the node, naming it", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const executeId = await openStep(app, "P1-N003", "execute");
    await call(app, "task_close", {
      taskId: executeId,
      status: "closed",
      summary: "Built it.",
      branch: "a-branch",
    });
    const checkNode = stateAtHead(repo).nodes.find(
      (n) => n.parent === "P1-N003" && n.kind === "check",
    )!;
    const verifyId = await openStep(app, checkNode.id, "verify");
    const refused = await call(app, "node_update", {
      nodeId: "P1-N003",
      reason: "try to change the tools mid-verify",
      tools: null,
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain(verifyId);
    expect(refused.content[0]!.text).toContain(
      "not the worker's or the reviewer's to change",
    );
  });
});

describe("parseToolsSettings, the project default (criterion 5)", () => {
  it("reads none when the file does not exist", () => {
    expect(parseToolsSettings(null)).toEqual({
      beforeClose: [],
      atVerify: [],
      afterMerge: [],
    });
  });

  it("reads none when the text is not JSON", () => {
    expect(parseToolsSettings("not json")).toEqual({
      beforeClose: [],
      atVerify: [],
      afterMerge: [],
    });
  });

  it("reads none when the file carries no tools section, or tools is not an object", () => {
    expect(parseToolsSettings(JSON.stringify({ fire: {} }))).toEqual({
      beforeClose: [],
      atVerify: [],
      afterMerge: [],
    });
    expect(parseToolsSettings(JSON.stringify({ tools: "on" }))).toEqual({
      beforeClose: [],
      atVerify: [],
      afterMerge: [],
    });
  });

  it("reads a full, valid section", () => {
    const text = JSON.stringify({
      tools: {
        beforeClose: ["ci.yml"],
        atVerify: ["verify.yml"],
        afterMerge: ["deploy.yml", "notify.yml"],
      },
    });
    expect(parseToolsSettings(text)).toEqual({
      beforeClose: ["ci.yml"],
      atVerify: ["verify.yml"],
      afterMerge: ["deploy.yml", "notify.yml"],
    });
  });

  it("falls back to none for each point independently when it is wrongly typed", () => {
    const text = JSON.stringify({
      tools: {
        beforeClose: "not an array",
        atVerify: ["verify.yml"],
        afterMerge: [1, 2],
      },
    });
    expect(parseToolsSettings(text)).toEqual({
      beforeClose: [],
      atVerify: ["verify.yml"],
      afterMerge: [],
    });
  });
});

describe("effectiveTools, the one resolution function (criterion 6)", () => {
  it("answers the node's own list for a point it gives", () => {
    const n = plan().nodes.find((x) => x.id === "P1-N003")!;
    expect(effectiveTools(n, "beforeClose")).toEqual(["ci.yml"]);
  });

  it("falls back to the project's default for a point the node leaves absent", () => {
    const n = plan().nodes.find((x) => x.id === "P1-N003")!;
    expect(
      effectiveTools(n, "atVerify", {
        beforeClose: [],
        atVerify: ["verify.yml"],
        afterMerge: [],
      }),
    ).toEqual(["verify.yml"]);
  });

  it("answers empty with no settings and no node list", () => {
    const n = plan().nodes.find((x) => x.id === "P1-N004")!;
    expect(effectiveTools(n, "beforeClose")).toEqual([]);
  });

  it("takes no project default for a point the node gives empty", () => {
    const n = {
      ...plan().nodes.find((x) => x.id === "P1-N003")!,
      tools: { beforeClose: [] },
    };
    expect(
      effectiveTools(n, "beforeClose", {
        beforeClose: ["project-default.yml"],
        atVerify: [],
        afterMerge: [],
      }),
    ).toEqual([]);
  });
});

describe("no invariant for tools (criterion 8)", () => {
  it("passes check with a workflow name that names no real file: check makes no GitHub call", () => {
    const state = plan();
    const findings = checkState(state).findings.filter(
      (f) => f.severity === "violation",
    );
    expect(findings).toHaveLength(0);
  });
});

describe("the claim's tools (criterion 9)", () => {
  it("task_next answers the node's own tools within its record", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const next = await call(app, "task_next", { role: "implementer" });
    const nextNode = (
      next.structuredContent!.next as { node: Record<string, unknown> }
    ).node;
    expect(nextNode.id).toBe("P1-N003");
    expect(nextNode.tools).toEqual({ beforeClose: ["ci.yml"] });
  });

  it("task_open answers the node's own tools within its record", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const opened = await call(app, "task_open", {
      nodeId: "P1-N003",
      step: "execute",
      role: "implementer",
      taken: "assistant",
    });
    expect(opened.isError).toBeUndefined();
    const answeredNode = opened.structuredContent!.node as Record<
      string,
      unknown
    >;
    expect(answeredNode.tools).toEqual({ beforeClose: ["ci.yml"] });
  });

  it("plan_read with a node answers its tools too", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const read = await call(app, "plan_read", { node: "P1-N003" });
    expect(
      (read.structuredContent!.node as Record<string, unknown>).tools,
    ).toEqual({ beforeClose: ["ci.yml"] });
  });
});
