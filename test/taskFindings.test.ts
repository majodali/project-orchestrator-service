import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../src/httpApp.js";
import { StateStore } from "../src/model/store.js";
import type { State } from "../src/model/schema.js";
import { node, stateJson, task } from "./support/states.js";
import {
  FAKE_MCP_TOKEN,
  FakePullRequests,
  FakeRepository,
  NOW,
  SHA_A,
  viewEnv,
} from "./support/view.js";

/**
 * `task_close`'s findings (P6-N011, child A, criterion 7): each a
 * kind and one line, refused on any step but `verify` and for a kind
 * outside the project's set, kept on the task and summed by kind.
 */

const ORIGINAL_ENV = { ...process.env };

function stateWithVerify(): State {
  return {
    schema: 0,
    project: "majodali/project-orchestrator-service",
    nodes: [
      node({
        id: "P1-N001",
        title: "The node under review",
        stage: "verifying",
      }),
      node({
        id: "P1-N002",
        title: "Verification of the node under review",
        kind: "check",
        parent: "P1-N001",
        stage: "specified",
      }),
    ],
    tasks: [
      task({
        id: "T001",
        node: "P1-N001",
        step: "execute",
        status: "open",
        closed: null,
        ref: null,
        summary: null,
      }),
      task({
        id: "T002",
        node: "P1-N002",
        step: "verify",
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
  return repo;
}

function appOver(repo: FakeRepository) {
  const store = new StateStore({ reader: repo, writer: repo, now: () => NOW });
  return createApp({
    state: { store, now: () => NOW, pullRequests: new FakePullRequests() },
  });
}

async function call(
  app: ReturnType<typeof createApp>,
  name: string,
  args: Record<string, unknown>,
) {
  const res = await app.request("/mcp", {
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

describe("task_close: findings", () => {
  it("keeps findings on a verify close, each a kind and one line", async () => {
    const repo = repoWith(stateWithVerify());
    const app = appOver(repo);
    const closed = await call(app, "task_close", {
      taskId: "T002",
      status: "closed",
      summary: "Checked every criterion.",
      findings: [
        { kind: "defect", text: "A defect found in review." },
        { kind: "process", text: "A process gap." },
      ],
    });
    expect(closed.isError).toBeUndefined();
    const t = stateAtHead(repo).tasks.find((t) => t.id === "T002")!;
    expect(t.findings).toEqual([
      { kind: "defect", text: "A defect found in review." },
      { kind: "process", text: "A process gap." },
    ]);
  });

  it("keeps findings on a blocked verify close too: a close with none passes or fails nothing on its own", async () => {
    const repo = repoWith(stateWithVerify());
    const app = appOver(repo);
    const blocked = await call(app, "task_close", {
      taskId: "T002",
      status: "blocked",
      summary: "A criterion was unmet.",
      findings: [{ kind: "criterion-unmet", text: "Criterion 3 was not met." }],
    });
    expect(blocked.isError).toBeUndefined();
    const t = stateAtHead(repo).tasks.find((t) => t.id === "T002")!;
    expect(t.findings).toEqual([
      { kind: "criterion-unmet", text: "Criterion 3 was not met." },
    ]);
  });

  it("accepts a close with no findings, counted as none", async () => {
    const repo = repoWith(stateWithVerify());
    const app = appOver(repo);
    const closed = await call(app, "task_close", {
      taskId: "T002",
      status: "closed",
      summary: "Checked every criterion.",
    });
    expect(closed.isError).toBeUndefined();
    const t = stateAtHead(repo).tasks.find((t) => t.id === "T002")!;
    expect(t.findings).toBeUndefined();
  });

  it("refuses a kind outside the project's set, naming the kind and the set, nothing committed", async () => {
    const repo = repoWith(stateWithVerify());
    const app = appOver(repo);
    const closed = await call(app, "task_close", {
      taskId: "T002",
      status: "closed",
      summary: "Checked every criterion.",
      findings: [{ kind: "not-a-real-kind", text: "x" }],
    });
    expect(closed.isError).toBe(true);
    expect(closed.content[0]!.text).toContain("not-a-real-kind");
    expect(closed.content[0]!.text).toContain("defect");
    expect(repo.commits).toHaveLength(0);
  });

  it("refuses findings on any step but verify, naming the step, nothing committed", async () => {
    const repo = repoWith(stateWithVerify());
    const app = appOver(repo);
    const closed = await call(app, "task_close", {
      taskId: "T001",
      status: "closed",
      summary: "Built the thing.",
      pr: "majodali/project-orchestrator-service#1",
      findings: [{ kind: "defect", text: "x" }],
    });
    expect(closed.isError).toBe(true);
    expect(closed.content[0]!.text).toContain("execute");
    expect(repo.commits).toHaveLength(0);
  });

  it("refuses more than 20 findings, and a line over 200 characters, at the tool's own input schema", async () => {
    const repo = repoWith(stateWithVerify());
    const app = appOver(repo);
    const tooMany = await call(app, "task_close", {
      taskId: "T002",
      status: "closed",
      summary: "Checked every criterion.",
      findings: Array.from({ length: 21 }, () => ({
        kind: "defect",
        text: "x",
      })),
    });
    expect(tooMany.isError).toBe(true);
    expect(repo.commits).toHaveLength(0);

    const tooLong = await call(app, "task_close", {
      taskId: "T002",
      status: "closed",
      summary: "Checked every criterion.",
      findings: [{ kind: "defect", text: "x".repeat(201) }],
    });
    expect(tooLong.isError).toBe(true);
    expect(repo.commits).toHaveLength(0);
  });
});
