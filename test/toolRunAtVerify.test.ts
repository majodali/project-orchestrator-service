import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../src/httpApp.js";
import { journalPathFor, StateStore } from "../src/model/store.js";
import type { State } from "../src/model/schema.js";
import { node, stateJson, task } from "./support/states.js";
import {
  FAKE_MCP_TOKEN,
  FakePullRequestDetails,
  FakePullRequests,
  FakeRepository,
  FakeToolRun,
  NOW,
  SHA_A,
  viewEnv,
} from "./support/view.js";

/**
 * The tool point at verification (P6-N007, child A3, docs/specs/
 * p6-n007-tool-points-in-the-service.md, Criteria of child A3): a
 * `verify` claim starts each tool of the verified node's effective
 * `atVerify` list through A2's own module, and a `verify` close reads
 * each verdict, records it on the task and names it in the answer —
 * refusing no close for it (D610). The GitHub seam's own shapes are
 * test/toolRunClient.test.ts's; `ensureToolRun`'s own idempotence is
 * test/toolRunOrchestration.test.ts's. This file is the wiring.
 */

const ORIGINAL_ENV = { ...process.env };
const SERVICE_REPO = "majodali/project-orchestrator-service";
const PR = `${SERVICE_REPO}#10`;
const SUBJECT_COMMIT = "c".repeat(40);

function plan(): State {
  return {
    schema: 0,
    project: "majodali/project-orchestrator",
    nodes: [
      node({ id: "P1-N001", title: "A line of work", stage: "broken-down" }),
      node({
        id: "P1-N002",
        title: "A node with one atVerify tool",
        stage: "verifying",
        parent: "P1-N001",
        repository: SERVICE_REPO,
        tools: { atVerify: ["verify.yml"] },
      }),
      node({
        id: "P1-N003",
        title: "Verification of P1-N002",
        kind: "check",
        stage: "specified",
        parent: "P1-N002",
        outcome: "P1-N002 is verified against its outcome.",
      }),
      node({
        id: "P1-N004",
        title: "A node with no tools at all",
        stage: "verifying",
        parent: "P1-N001",
        repository: SERVICE_REPO,
      }),
      node({
        id: "P1-N005",
        title: "Verification of P1-N004",
        kind: "check",
        stage: "specified",
        parent: "P1-N004",
        outcome: "P1-N004 is verified against its outcome.",
      }),
      node({
        id: "P1-N006",
        title: "A node with an atVerify tool but no pull request yet",
        stage: "verifying",
        parent: "P1-N001",
        repository: SERVICE_REPO,
        tools: { atVerify: ["verify.yml"] },
      }),
      node({
        id: "P1-N007",
        title: "Verification of P1-N006",
        kind: "check",
        stage: "specified",
        parent: "P1-N006",
        outcome: "P1-N006 is verified against its outcome.",
      }),
    ],
    tasks: [
      task({ id: "T001", node: "P1-N002", step: "execute", pr: PR }),
      task({
        id: "T002",
        node: "P1-N004",
        step: "execute",
        pr: `${SERVICE_REPO}#11`,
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

function appOver(
  repo: FakeRepository,
  pullRequests = new FakePullRequests(),
  toolRun = new FakeToolRun(),
  pullRequestDetails = new FakePullRequestDetails(),
) {
  const store = new StateStore({ reader: repo, writer: repo, now: () => NOW });
  return createApp({
    state: { store, now: () => NOW, pullRequests, toolRun, pullRequestDetails },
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
      params: {
        name,
        arguments:
          name === "task_open" ? { ...args, taken: "assistant" } : args,
      },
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

function journalAtHead(repo: FakeRepository): string {
  return (
    repo.files.get(repo.heads.get("main")!)!.get(journalPathFor(NOW)) ?? ""
  );
}

async function openVerify(
  app: ReturnType<typeof createApp>,
  nodeId: string,
): Promise<{ taskId: string; result: Record<string, unknown> }> {
  const opened = await call(app, "task_open", { nodeId, step: "verify" });
  expect(opened.isError).toBeUndefined();
  return {
    taskId: opened.structuredContent!.taskId as string,
    result: opened.structuredContent!,
  };
}

beforeEach(() => viewEnv());
afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

describe("the verify claim (criteria 1 to 3, 7, 8)", () => {
  it("starts each atVerify tool, naming the workflow, dispatched ref, that it was dispatched, and the runs URL", async () => {
    const repo = repoWith(plan());
    const prs = new FakePullRequests();
    prs.set(PR, { headSha: SUBJECT_COMMIT });
    const toolRun = new FakeToolRun();
    const app = appOver(repo, prs, toolRun);
    const { result } = await openVerify(app, "P1-N003");
    expect(toolRun.dispatches).toHaveLength(1);
    expect(toolRun.dispatches[0]).toMatchObject({
      owner: "majodali",
      repo: "project-orchestrator-service",
      workflowFile: "verify.yml",
      ref: "main",
    });
    const input = JSON.parse(toolRun.dispatches[0]!.toolInputText) as Record<
      string,
      unknown
    >;
    expect(input.point).toBe("atVerify");
    expect(input.node).toBe("P1-N002");
    expect(input.subjectCommit).toBe(SUBJECT_COMMIT);
    expect(input.dispatchedRef).toBe("main");
    expect(result.toolRuns).toEqual([
      {
        workflow: "verify.yml",
        pullRequest: PR,
        dispatchedRef: "main",
        dispatched: true,
        runsUrl:
          "https://github.com/majodali/project-orchestrator-service/actions/workflows/verify.yml",
      },
    ]);
    const journal = journalAtHead(repo);
    expect(journal).toContain('"event":"tool-run"');
    expect(journal).toContain('"point":"atVerify"');
  });

  it("makes no GitHub call for a node whose effective atVerify list is empty (criterion 7)", async () => {
    const repo = repoWith(plan());
    const prs = new FakePullRequests();
    const toolRun = new FakeToolRun();
    const app = appOver(repo, prs, toolRun);
    const { result } = await openVerify(app, "P1-N005");
    expect(toolRun.dispatches).toHaveLength(0);
    expect(result.toolRuns).toBeUndefined();
  });

  it("answers no toolRuns, and makes no dispatch, for a node with an atVerify tool but no pull request yet", async () => {
    const repo = repoWith(plan());
    const toolRun = new FakeToolRun();
    const app = appOver(repo, new FakePullRequests(), toolRun);
    const { result } = await openVerify(app, "P1-N007");
    expect(toolRun.dispatches).toHaveLength(0);
    expect(result.toolRuns).toBeUndefined();
  });

  it("names a tool that cannot be started in the answer, without refusing the claim (criterion 8, RU-013)", async () => {
    const repo = repoWith(plan());
    const prs = new FakePullRequests();
    prs.set(PR, { headSha: SUBJECT_COMMIT });
    const toolRun = new FakeToolRun();
    toolRun.failDispatch("workflow not found");
    const app = appOver(repo, prs, toolRun);
    const opened = await call(app, "task_open", {
      nodeId: "P1-N003",
      step: "verify",
      taken: "assistant",
    });
    expect(opened.isError).toBeUndefined();
    const toolRuns = opened.structuredContent!.toolRuns as Array<
      Record<string, unknown>
    >;
    expect(toolRuns).toHaveLength(1);
    expect(toolRuns[0]!.dispatched).toBe(false);
    expect(toolRuns[0]!.error).toContain("workflow not found");
  });
});

describe("the verify close (criteria 4 to 6, 8, 9)", () => {
  it("records a passing verdict on the task and names it in the answer, accepting the closed close", async () => {
    const repo = repoWith(plan());
    const prs = new FakePullRequests();
    prs.set(PR, { headSha: SUBJECT_COMMIT });
    const toolRun = new FakeToolRun();
    const app = appOver(repo, prs, toolRun);
    const { taskId } = await openVerify(app, "P1-N003");
    const closed = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Verified against the outcome.",
      report: "Every criterion holds.",
    });
    expect(closed.isError).toBeUndefined();
    expect(closed.structuredContent!.toolRuns).toEqual([
      {
        workflow: "verify.yml",
        pullRequest: PR,
        verdict: "passed",
        report: { kind: "none" },
      },
    ]);
    const closedTask = stateAtHead(repo).tasks.find((t) => t.id === taskId)!;
    expect(closedTask.toolRuns).toEqual([
      {
        workflow: "verify.yml",
        pullRequest: PR,
        verdict: "passed",
        report: { kind: "none" },
      },
    ]);
    expect(closedTask.status).toBe("closed");
  });

  it("accepts a closed close naming a failed verdict (criterion 4, D610): the service refuses nothing for it", async () => {
    const repo = repoWith(plan());
    const prs = new FakePullRequests();
    prs.set(PR, { headSha: SUBJECT_COMMIT });
    const toolRun = new FakeToolRun();
    toolRun.setVerdict("verify.yml", {
      state: "failed",
      conclusion: "failure",
      runUrl:
        "https://github.com/majodali/project-orchestrator-service/actions/runs/9",
    });
    const app = appOver(repo, prs, toolRun);
    const { taskId } = await openVerify(app, "P1-N003");
    const closed = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Verified against the outcome regardless.",
      report: "The tool failed; judged against the criteria by hand.",
    });
    expect(closed.isError).toBeUndefined();
    expect(closed.structuredContent!.toolRuns).toEqual([
      {
        workflow: "verify.yml",
        pullRequest: PR,
        verdict: "failed",
        conclusion: "failure",
        runUrl:
          "https://github.com/majodali/project-orchestrator-service/actions/runs/9",
        report: { kind: "none" },
      },
    ]);
    const closedTask = stateAtHead(repo).tasks.find((t) => t.id === taskId)!;
    expect(closedTask.toolRuns![0]!.verdict).toBe("failed");
  });

  it("records a verdict not yet read as unread, refusing nothing (criterion 5)", async () => {
    const repo = repoWith(plan());
    const prs = new FakePullRequests();
    prs.set(PR, { headSha: SUBJECT_COMMIT });
    const toolRun = new FakeToolRun();
    toolRun.setVerdict("verify.yml", { state: "pending" });
    const app = appOver(repo, prs, toolRun);
    const { taskId } = await openVerify(app, "P1-N003");
    const closed = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Verified against the outcome.",
      report: "Checked by hand; the tool is still running.",
    });
    expect(closed.isError).toBeUndefined();
    expect(closed.structuredContent!.toolRuns).toEqual([
      {
        workflow: "verify.yml",
        pullRequest: PR,
        verdict: "unread",
        report: { kind: "none" },
      },
    ]);
  });

  it("records each verdict the same way at a blocked close, never refusing for one (criterion 6)", async () => {
    const repo = repoWith(plan());
    const prs = new FakePullRequests();
    prs.set(PR, { headSha: SUBJECT_COMMIT });
    const toolRun = new FakeToolRun();
    toolRun.setVerdict("verify.yml", {
      state: "failed",
      conclusion: "failure",
      runUrl: null,
    });
    const app = appOver(repo, prs, toolRun);
    const { taskId } = await openVerify(app, "P1-N003");
    const closed = await call(app, "task_close", {
      taskId,
      status: "blocked",
      summary: "Criterion 3 is unmet.",
      report: "Criterion 3 is unmet; the tool also failed.",
    });
    expect(closed.isError).toBeUndefined();
    const closedTask = stateAtHead(repo).tasks.find((t) => t.id === taskId)!;
    expect(closedTask.toolRuns).toEqual([
      {
        workflow: "verify.yml",
        pullRequest: PR,
        verdict: "failed",
        conclusion: "failure",
        report: { kind: "none" },
      },
    ]);
  });

  it("makes no GitHub call, and sets no toolRuns, for a node whose effective atVerify list is empty (criterion 7)", async () => {
    const repo = repoWith(plan());
    const toolRun = new FakeToolRun();
    const app = appOver(repo, new FakePullRequests(), toolRun);
    const opened = await call(app, "task_open", {
      nodeId: "P1-N005",
      step: "verify",
      taken: "assistant",
    });
    const taskId = opened.structuredContent!.taskId as string;
    const closed = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Verified against the outcome.",
      report: "Every criterion holds.",
    });
    expect(closed.isError).toBeUndefined();
    expect(toolRun.dispatches).toHaveLength(0);
    expect(closed.structuredContent!.toolRuns).toBeUndefined();
    expect(
      stateAtHead(repo).tasks.find((t) => t.id === taskId)!.toolRuns,
    ).toBeUndefined();
  });

  it("names a tool that could not be read at the close, without refusing the close (criterion 8, RU-013)", async () => {
    const repo = repoWith(plan());
    const prs = new FakePullRequests();
    prs.set(PR, { headSha: SUBJECT_COMMIT });
    const toolRun = new FakeToolRun();
    // Still running at the claim, so no close line is written there
    // and the close below makes its own read attempt.
    toolRun.setVerdict("verify.yml", { state: "pending" });
    const app = appOver(repo, prs, toolRun);
    const { taskId } = await openVerify(app, "P1-N003");
    toolRun.failRead("GitHub is unavailable");
    const closed = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Verified against the outcome.",
      report: "Checked by hand; the tool's run could not be read.",
    });
    expect(closed.isError).toBeUndefined();
    const toolRuns = closed.structuredContent!.toolRuns as Array<
      Record<string, unknown>
    >;
    expect(toolRuns[0]!.verdict).toBe("unread");
    expect(toolRuns[0]!.error).toContain("GitHub is unavailable");
  });

  it("answers the recorded verdicts within the task's own record by plan_read, task_open and task_next (criterion 9)", async () => {
    const repo = repoWith(plan());
    const prs = new FakePullRequests();
    prs.set(PR, { headSha: SUBJECT_COMMIT });
    const toolRun = new FakeToolRun();
    const app = appOver(repo, prs, toolRun);
    const { taskId } = await openVerify(app, "P1-N003");
    const closed = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Verified against the outcome.",
      report: "Every criterion holds.",
    });
    expect(closed.isError).toBeUndefined();

    const read = await call(app, "plan_read", { node: "P1-N003" });
    expect(read.isError).toBeUndefined();
    const readNode = read.structuredContent!.node as Record<string, unknown>;
    const readTasks = readNode.tasks as Array<Record<string, unknown>>;
    const readTask = readTasks.find((t) => t.id === taskId)!;
    expect(readTask.toolRuns).toEqual([
      {
        workflow: "verify.yml",
        pullRequest: PR,
        verdict: "passed",
        report: { kind: "none" },
      },
    ]);
    // `task_open` and `task_next`'s own claim envelope (P2-N081) is
    // thin by design (`EnvelopeTask`, test/claimEnvelope.test.ts): its
    // carrying `toolRuns` too, when the field is set, is that unit
    // test's own.
  });
});
