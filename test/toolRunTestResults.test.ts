import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../src/httpApp.js";
import { closeTask, nextDecisionId } from "../src/model/loop.js";
import { journalPathFor, StateStore } from "../src/model/store.js";
import type { State } from "../src/model/schema.js";
import { toolRunIdentifier } from "../src/toolRun/ledger.js";
import { TOOL_REPORT_ARTIFACT_NAME } from "../src/toolRun/report.js";
import { node, stateJson, task } from "./support/states.js";
import {
  FAKE_MCP_TOKEN,
  FakePullRequests,
  FakeRepository,
  FakeToolRun,
  NOW,
  SHA_A,
  viewEnv,
} from "./support/view.js";
import { buildZip } from "./support/zip.js";

/**
 * The per-criterion test result (docs/specs/
 * p5-n128-test-result-on-a-criterion.md, criteria 3 to 9): the report
 * each effective `atVerify` run carries, matched to the verified
 * node's criteria by the test each names. The low-level reasons the
 * report itself can be unread are test/toolReport.test.ts's; this file
 * is the wiring into a `verify` close.
 */

const ORIGINAL_ENV = { ...process.env };
const SERVICE_REPO = "majodali/project-orchestrator-service";
const SUBJECT_COMMIT = "c".repeat(40);

function reportZip(report: unknown): Uint8Array {
  return buildZip("report.json", Buffer.from(JSON.stringify(report)), 0);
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
  pullRequests: FakePullRequests,
  toolRun: FakeToolRun,
) {
  const store = new StateStore({ reader: repo, writer: repo, now: () => NOW });
  return createApp({
    state: { store, now: () => NOW, pullRequests, toolRun },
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

async function openVerify(
  app: ReturnType<typeof createApp>,
  nodeId: string,
): Promise<string> {
  const opened = await call(app, "task_open", { nodeId, step: "verify" });
  expect(opened.isError).toBeUndefined();
  return opened.structuredContent!.taskId as string;
}

beforeEach(() => viewEnv());
afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

describe("criterion 7: no test named at all", () => {
  it("makes no artifact call and records no testResults", async () => {
    const plan: State = {
      schema: 0,
      project: "majodali/project-orchestrator",
      nodes: [
        node({ id: "P1-N001", title: "A line of work", stage: "broken-down" }),
        node({
          id: "P1-N002",
          title: "A node with a criterion naming no test",
          stage: "verifying",
          parent: "P1-N001",
          repository: SERVICE_REPO,
          tools: { atVerify: ["verify.yml"] },
          criteria: [{ id: "1", text: "It works." }],
        }),
        node({
          id: "P1-N003",
          kind: "check",
          title: "Verification of P1-N002",
          stage: "specified",
          parent: "P1-N002",
          outcome: "P1-N002 is verified against its outcome.",
        }),
      ],
      tasks: [
        task({
          id: "T001",
          node: "P1-N002",
          step: "execute",
          pr: `${SERVICE_REPO}#10`,
        }),
      ],
      decisions: [],
    };
    const repo = repoWith(plan);
    const prs = new FakePullRequests();
    prs.set(`${SERVICE_REPO}#10`, { headSha: SUBJECT_COMMIT });
    const toolRun = new FakeToolRun();
    const app = appOver(repo, prs, toolRun);
    const taskId = await openVerify(app, "P1-N003");
    const closed = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Verified against the outcome.",
      report: "Every criterion holds.",
      verdicts: [{ id: "1", verdict: "met" }],
    });
    expect(closed.isError).toBeUndefined();
    expect(closed.structuredContent!.testResults).toBeUndefined();
    expect(toolRun.listArtifactCalls).toHaveLength(0);
    expect(toolRun.downloadCalls).toHaveLength(0);
    const closedTask = stateAtHead(repo).tasks.find((t) => t.id === taskId)!;
    expect(closedTask.testResults).toBeUndefined();
    expect(closedTask.toolRuns![0]!.report).toEqual({ kind: "none" });
  });
});

describe("criteria 3, 4, 7, 9: two atVerify reports, matched by test name", () => {
  function plan(): State {
    return {
      schema: 0,
      project: "majodali/project-orchestrator",
      nodes: [
        node({ id: "P1-N001", title: "A line of work", stage: "broken-down" }),
        node({
          id: "P1-N002",
          title: "A node naming two criterion tests",
          stage: "verifying",
          parent: "P1-N001",
          repository: SERVICE_REPO,
          tools: { atVerify: ["verify-a.yml", "verify-b.yml"] },
          criteria: [
            { id: "1", text: "Alpha works.", test: "alpha" },
            { id: "2", text: "Beta works.", test: "beta" },
          ],
        }),
        node({
          id: "P1-N003",
          kind: "check",
          title: "Verification of P1-N002",
          stage: "specified",
          parent: "P1-N002",
          outcome: "P1-N002 is verified against its outcome.",
        }),
      ],
      tasks: [
        task({
          id: "T001",
          node: "P1-N002",
          step: "execute",
          pr: `${SERVICE_REPO}#10`,
        }),
      ],
      decisions: [],
    };
  }

  function appWithTwoReports(
    aResult: string,
    aRanAt: string,
    bResult: string,
    bRanAt: string,
  ) {
    const repo = repoWith(plan());
    const prs = new FakePullRequests();
    prs.set(`${SERVICE_REPO}#10`, { headSha: SUBJECT_COMMIT });
    const toolRun = new FakeToolRun();
    const identifierA = toolRunIdentifier(
      "P1-N002",
      "atVerify",
      "verify-a.yml",
      SUBJECT_COMMIT,
    );
    const identifierB = toolRunIdentifier(
      "P1-N002",
      "atVerify",
      "verify-b.yml",
      SUBJECT_COMMIT,
    );
    toolRun.setVerdict("verify-a.yml", {
      state: "passed",
      runUrl: `https://github.com/${SERVICE_REPO}/actions/runs/101`,
    });
    toolRun.setVerdict("verify-b.yml", {
      state: "passed",
      runUrl: `https://github.com/${SERVICE_REPO}/actions/runs/102`,
    });
    toolRun.setArtifacts(101, [
      {
        id: 201,
        name: TOOL_REPORT_ARTIFACT_NAME,
        sizeInBytes: 10,
        expired: false,
      },
    ]);
    toolRun.setArtifactZip(
      201,
      reportZip({
        toolRun: identifierA,
        ranAt: "2026-12-10T09:00:00Z",
        tests: [{ name: "alpha", result: aResult, ranAt: aRanAt }],
      }),
    );
    toolRun.setArtifacts(102, [
      {
        id: 202,
        name: TOOL_REPORT_ARTIFACT_NAME,
        sizeInBytes: 10,
        expired: false,
      },
    ]);
    toolRun.setArtifactZip(
      202,
      reportZip({
        toolRun: identifierB,
        ranAt: "2026-12-10T09:00:00Z",
        tests: [{ name: "alpha", result: bResult, ranAt: bRanAt }],
      }),
    );
    return { app: appOver(repo, prs, toolRun), repo, toolRun };
  }

  it("the later run time answers; a test no report carries is not-found", async () => {
    const { app, repo } = appWithTwoReports(
      "passed",
      "2026-12-10T10:00:00Z",
      "failed",
      "2026-12-10T11:00:00Z",
    );
    const taskId = await openVerify(app, "P1-N003");
    const closed = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Verified against the outcome.",
      report: "Every criterion holds.",
      verdicts: [
        { id: "1", verdict: "met" },
        { id: "2", verdict: "met" },
      ],
    });
    expect(closed.isError).toBeUndefined();
    expect(closed.structuredContent!.testResults).toEqual([
      {
        id: "1",
        test: "alpha",
        result: "failed",
        ranAt: "2026-12-10T11:00:00Z",
        runUrl: `https://github.com/${SERVICE_REPO}/actions/runs/102`,
      },
      { id: "2", test: "beta", result: "not-found" },
    ]);
    const closedTask = stateAtHead(repo).tasks.find((t) => t.id === taskId)!;
    expect(closedTask.toolRuns!.map((r) => r.report)).toEqual([
      { kind: "read", count: 1 },
      { kind: "read", count: 1 },
    ]);
  });

  it("a tie in run time answers from the earlier toolRuns entry", async () => {
    const { app } = appWithTwoReports(
      "passed",
      "2026-12-10T10:00:00Z",
      "failed",
      "2026-12-10T10:00:00Z",
    );
    const taskId = await openVerify(app, "P1-N003");
    const closed = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Verified against the outcome.",
      report: "Every criterion holds.",
      verdicts: [
        { id: "1", verdict: "met" },
        { id: "2", verdict: "met" },
      ],
    });
    expect(closed.isError).toBeUndefined();
    const results = closed.structuredContent!.testResults as Array<
      Record<string, unknown>
    >;
    expect(results.find((r) => r.id === "1")).toMatchObject({
      result: "passed",
    });
  });
});

describe("criterion 8 (RU-019, D610): an accepted close despite a failed test", () => {
  it("accepts the closed close and records the failed result unchanged", async () => {
    const plan: State = {
      schema: 0,
      project: "majodali/project-orchestrator",
      nodes: [
        node({ id: "P1-N001", title: "A line of work", stage: "broken-down" }),
        node({
          id: "P1-N002",
          title: "A node whose test fails",
          stage: "verifying",
          parent: "P1-N001",
          repository: SERVICE_REPO,
          tools: { atVerify: ["verify.yml"] },
          criteria: [{ id: "1", text: "Alpha works.", test: "alpha" }],
        }),
        node({
          id: "P1-N003",
          kind: "check",
          title: "Verification of P1-N002",
          stage: "specified",
          parent: "P1-N002",
          outcome: "P1-N002 is verified against its outcome.",
        }),
      ],
      tasks: [
        task({
          id: "T001",
          node: "P1-N002",
          step: "execute",
          pr: `${SERVICE_REPO}#10`,
        }),
      ],
      decisions: [],
    };
    const repo = repoWith(plan);
    const prs = new FakePullRequests();
    prs.set(`${SERVICE_REPO}#10`, { headSha: SUBJECT_COMMIT });
    const toolRun = new FakeToolRun();
    const identifier = toolRunIdentifier(
      "P1-N002",
      "atVerify",
      "verify.yml",
      SUBJECT_COMMIT,
    );
    toolRun.setVerdict("verify.yml", {
      state: "passed",
      runUrl: `https://github.com/${SERVICE_REPO}/actions/runs/55`,
    });
    toolRun.setArtifacts(55, [
      {
        id: 60,
        name: TOOL_REPORT_ARTIFACT_NAME,
        sizeInBytes: 10,
        expired: false,
      },
    ]);
    toolRun.setArtifactZip(
      60,
      reportZip({
        toolRun: identifier,
        ranAt: "2026-12-10T09:00:00Z",
        tests: [{ name: "alpha", result: "failed" }],
      }),
    );
    const app = appOver(repo, prs, toolRun);
    const taskId = await openVerify(app, "P1-N003");
    const closed = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Verified against the outcome; the failing test is unrelated.",
      report: "The test failed, but every criterion is met by inspection.",
      verdicts: [{ id: "1", verdict: "met" }],
    });
    expect(closed.isError).toBeUndefined();
    expect(closed.structuredContent!.testResults).toEqual([
      {
        id: "1",
        test: "alpha",
        result: "failed",
        ranAt: "2026-12-10T09:00:00Z",
        runUrl: `https://github.com/${SERVICE_REPO}/actions/runs/55`,
      },
    ]);
  });
});

describe("criterion 7: no report read at all", () => {
  it("records no testResults; the reason stands on toolRuns", async () => {
    const plan: State = {
      schema: 0,
      project: "majodali/project-orchestrator",
      nodes: [
        node({ id: "P1-N001", title: "A line of work", stage: "broken-down" }),
        node({
          id: "P1-N002",
          title: "A node whose artifact is missing",
          stage: "verifying",
          parent: "P1-N001",
          repository: SERVICE_REPO,
          tools: { atVerify: ["verify.yml"] },
          criteria: [{ id: "1", text: "Alpha works.", test: "alpha" }],
        }),
        node({
          id: "P1-N003",
          kind: "check",
          title: "Verification of P1-N002",
          stage: "specified",
          parent: "P1-N002",
          outcome: "P1-N002 is verified against its outcome.",
        }),
      ],
      tasks: [
        task({
          id: "T001",
          node: "P1-N002",
          step: "execute",
          pr: `${SERVICE_REPO}#10`,
        }),
      ],
      decisions: [],
    };
    const repo = repoWith(plan);
    const prs = new FakePullRequests();
    prs.set(`${SERVICE_REPO}#10`, { headSha: SUBJECT_COMMIT });
    const toolRun = new FakeToolRun();
    toolRun.setVerdict("verify.yml", {
      state: "passed",
      runUrl: `https://github.com/${SERVICE_REPO}/actions/runs/77`,
    });
    // No artifact set for run 77: listArtifacts answers an empty list.
    const app = appOver(repo, prs, toolRun);
    const taskId = await openVerify(app, "P1-N003");
    const closed = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Verified against the outcome.",
      report: "The report could not be read; judged by hand.",
      verdicts: [{ id: "1", verdict: "met" }],
    });
    expect(closed.isError).toBeUndefined();
    expect(closed.structuredContent!.testResults).toBeUndefined();
    const closedTask = stateAtHead(repo).tasks.find((t) => t.id === taskId)!;
    expect(closedTask.testResults).toBeUndefined();
    expect(closedTask.toolRuns![0]!.report).toMatchObject({ kind: "unread" });
  });
});

describe("closeTask refuses testResults on any step but verify (criterion 6)", () => {
  it("throws, naming the step", () => {
    const state: State = {
      schema: 0,
      project: "majodali/project-orchestrator",
      nodes: [
        node({ id: "P1-N001", title: "A line of work", stage: "executing" }),
      ],
      tasks: [
        task({ id: "T001", node: "P1-N001", step: "execute", status: "open" }),
      ],
      decisions: [],
    };
    expect(() =>
      closeTask(
        state,
        {
          taskId: "T001",
          status: "closed",
          summary: "Built it.",
          testResults: [{ id: "1", test: "alpha", result: "not-found" }],
        },
        null,
        "2026-12-10",
        "2026-12-10T10:00:00Z",
        nextDecisionId,
      ),
    ).toThrow(/testResults is only for a verify close, not execute/);
  });
});
