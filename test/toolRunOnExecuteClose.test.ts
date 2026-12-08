import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../src/httpApp.js";
import { journalPathFor, StateStore } from "../src/model/store.js";
import type { Fence, State } from "../src/model/schema.js";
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
 * The fifth check at an execute close (P6-N007, child A2, docs/specs/
 * p6-n007-tool-points-in-the-service.md, Criteria of child A2): last,
 * after the fence check, the only one of the five that starts work.
 * The GitHub seam's own shapes are test/toolRunClient.test.ts's;
 * `ensureToolRun`'s own idempotence is test/toolRunOrchestration.test.ts's.
 * This file is the wiring: the node's effective `beforeClose` list
 * resolved, dispatched, read and recorded through `task_close`.
 */

const ORIGINAL_ENV = { ...process.env };
const SERVICE_REPO = "majodali/project-orchestrator-service";

const SRC_FENCE: Fence = {
  patterns: ["src/**"],
  derivesFrom: null,
  note: null,
};

function plan(): State {
  return {
    schema: 0,
    project: "majodali/project-orchestrator",
    nodes: [
      node({ id: "P1-N001", title: "A line of work", stage: "broken-down" }),
      node({
        id: "P1-N002",
        title: "A node with one before-close tool",
        stage: "specified",
        parent: "P1-N001",
        repository: SERVICE_REPO,
        tools: { beforeClose: ["ci.yml"] },
      }),
      node({
        id: "P1-N003",
        title: "A node with no tools at all",
        stage: "specified",
        parent: "P1-N001",
        repository: SERVICE_REPO,
      }),
      node({
        id: "P1-N004",
        title: "A node with a before-close tool and a fence",
        stage: "specified",
        parent: "P1-N001",
        repository: SERVICE_REPO,
        fence: "src-fence",
        tools: { beforeClose: ["ci.yml"] },
      }),
      node({
        id: "P1-N005",
        title: "A node with two before-close tools",
        stage: "specified",
        parent: "P1-N001",
        repository: SERVICE_REPO,
        tools: { beforeClose: ["ci.yml", "lint.yml"] },
      }),
      node({
        id: "P1-N006",
        title: "A specified node offering specify, with tools set",
        stage: "planned",
        parent: "P1-N001",
        repository: SERVICE_REPO,
        tools: { beforeClose: ["ci.yml"] },
      }),
      node({
        id: "P1-N007",
        title: "A specified node offering break down, with tools set",
        stage: "specified",
        nextStep: "break down",
        parent: "P1-N001",
        repository: SERVICE_REPO,
        tools: { beforeClose: ["ci.yml"] },
      }),
      node({
        id: "P1-N008",
        title:
          "A node with one before-close tool, for a blocked or needs-judgment close",
        stage: "specified",
        parent: "P1-N001",
        repository: SERVICE_REPO,
        tools: { beforeClose: ["ci.yml"] },
      }),
    ],
    tasks: [],
    decisions: [],
    fences: { "src-fence": SRC_FENCE },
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
) {
  const store = new StateStore({ reader: repo, writer: repo, now: () => NOW });
  return createApp({ state: { store, now: () => NOW, pullRequests, toolRun } });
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

async function openExecute(
  app: ReturnType<typeof createApp>,
  nodeId: string,
): Promise<string> {
  const opened = await call(app, "task_open", {
    nodeId,
    step: "execute",
    role: "implementer",
    taken: "assistant",
    summary: "Build it.",
  });
  expect(opened.isError).toBeUndefined();
  return opened.structuredContent!.taskId as string;
}

beforeEach(() => viewEnv());
afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

describe("the fifth check: a passing before-close tool (criteria 1, 3, 7, 9)", () => {
  const PR = `${SERVICE_REPO}#10`;

  it("closes cleanly, dispatching the subject commit on the node's default branch", async () => {
    const repo = repoWith(plan());
    const prs = new FakePullRequests();
    prs.set(PR, { headSha: "c".repeat(40) });
    const toolRun = new FakeToolRun();
    const app = appOver(repo, prs, toolRun);
    const taskId = await openExecute(app, "P1-N002");
    const closed = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Built it.",
      pr: PR,
    });
    expect(closed.isError).toBeUndefined();
    expect(stateAtHead(repo).nodes.find((n) => n.id === "P1-N002")!.stage).toBe(
      "verifying",
    );
    expect(toolRun.dispatches).toHaveLength(1);
    expect(toolRun.dispatches[0]).toMatchObject({
      owner: "majodali",
      repo: "project-orchestrator-service",
      workflowFile: "ci.yml",
      ref: "main",
    });
    const input = JSON.parse(toolRun.dispatches[0]!.toolInputText) as Record<
      string,
      unknown
    >;
    expect(input.subjectCommit).toBe("c".repeat(40));
    expect(input.dispatchedRef).toBe("main");
    expect(input.point).toBe("beforeClose");
    expect(input.node).toBe("P1-N002");
    const journal = journalAtHead(repo);
    expect(journal).toContain('"event":"tool-run"');
    expect(journal).toContain('"event":"tool-run-closed"');
    expect(journal).toContain('"verdict":"passed"');
  });

  it("runs after the fence check, with the fence's own resolved paths in the tool input", async () => {
    const repo = repoWith(plan());
    const prs = new FakePullRequests();
    const FENCED_PR = `${SERVICE_REPO}#11`;
    prs.set(FENCED_PR, { headSha: "d".repeat(40) });
    prs.setChangedFiles(FENCED_PR, [{ filename: "src/good.ts" }]);
    const toolRun = new FakeToolRun();
    const app = appOver(repo, prs, toolRun);
    const taskId = await openExecute(app, "P1-N004");
    const closed = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Built it, inside the fence.",
      pr: FENCED_PR,
    });
    expect(closed.isError).toBeUndefined();
    const input = JSON.parse(toolRun.dispatches[0]!.toolInputText) as Record<
      string,
      unknown
    >;
    expect(input.fence).toEqual({
      name: "src-fence",
      include: ["src/**"],
      exclude: [],
    });
  });

  it("refuses a file outside the fence before ever dispatching a tool", async () => {
    const repo = repoWith(plan());
    const prs = new FakePullRequests();
    const FENCED_PR = `${SERVICE_REPO}#11`;
    prs.set(FENCED_PR, { headSha: "d".repeat(40) });
    prs.setChangedFiles(FENCED_PR, [{ filename: "elsewhere/bad.ts" }]);
    const toolRun = new FakeToolRun();
    const app = appOver(repo, prs, toolRun);
    const taskId = await openExecute(app, "P1-N004");
    const refused = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Strayed outside the fence.",
      pr: FENCED_PR,
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain("outside");
    expect(toolRun.dispatches).toEqual([]);
  });

  it("checks each tool of the effective list in order, stopping at the first failure", async () => {
    const repo = repoWith(plan());
    const prs = new FakePullRequests();
    const PR5 = `${SERVICE_REPO}#12`;
    prs.set(PR5, { headSha: "e".repeat(40) });
    const toolRun = new FakeToolRun();
    toolRun.setVerdict("lint.yml", {
      state: "failed",
      runUrl: "https://github.com/majodali/x/actions/runs/2",
      conclusion: "failure",
    });
    const app = appOver(repo, prs, toolRun);
    const taskId = await openExecute(app, "P1-N005");
    const refused = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Built it, but lint fails.",
      pr: PR5,
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain("lint.yml");
    expect(refused.content[0]!.text).toContain("failure");
    expect(toolRun.dispatches.map((d) => d.workflowFile)).toEqual([
      "ci.yml",
      "lint.yml",
    ]);
  });

  it("takes an execute close as before on a node with no tools (no GitHub call)", async () => {
    const repo = repoWith(plan());
    const prs = new FakePullRequests();
    const PR3 = `${SERVICE_REPO}#13`;
    const toolRun = new FakeToolRun();
    const app = appOver(repo, prs, toolRun);
    const taskId = await openExecute(app, "P1-N003");
    const closed = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Built it.",
      pr: PR3,
    });
    expect(closed.isError).toBeUndefined();
    expect(toolRun.dispatches).toEqual([]);
    expect(toolRun.reads).toEqual([]);
    expect(journalAtHead(repo)).not.toContain("tool-run");
  });
});

describe("the fifth check: a failure or no verdict yet (criteria 9, 10)", () => {
  const PR = `${SERVICE_REPO}#20`;

  it("refuses the close on a failure, naming the workflow, the run's URL and the conclusion", async () => {
    const repo = repoWith(plan());
    const prs = new FakePullRequests();
    prs.set(PR, { headSha: "1".repeat(40) });
    const toolRun = new FakeToolRun();
    toolRun.setVerdict("ci.yml", {
      state: "failed",
      runUrl: "https://github.com/majodali/x/actions/runs/5",
      conclusion: "failure",
    });
    const app = appOver(repo, prs, toolRun);
    const taskId = await openExecute(app, "P1-N002");
    const refused = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Built it, but CI is red.",
      pr: PR,
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain("ci.yml");
    expect(refused.content[0]!.text).toContain("failure");
    expect(refused.content[0]!.text).toContain(
      "https://github.com/majodali/x/actions/runs/5",
    );
    const t = stateAtHead(repo).tasks.find((x) => x.id === taskId)!;
    expect(t.status).toBe("open");
  });

  it("refuses the close with no verdict yet, naming that it is to be called again", async () => {
    const repo = repoWith(plan());
    const prs = new FakePullRequests();
    prs.set(PR, { headSha: "1".repeat(40) });
    const toolRun = new FakeToolRun();
    toolRun.setVerdict("ci.yml", { state: "pending" });
    const app = appOver(repo, prs, toolRun);
    const taskId = await openExecute(app, "P1-N002");
    const refused = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Built it; CI is still running.",
      pr: PR,
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain("ci.yml");
    expect(refused.content[0]!.text).toContain("running");
    expect(refused.content[0]!.text).toContain("call");
    expect(toolRun.dispatches).toHaveLength(1);
    expect(journalAtHead(repo)).toContain('"event":"tool-run"');
    expect(journalAtHead(repo)).not.toContain("tool-run-closed");
  });

  it("the open line survives the refused close (D612): a retry dispatches nothing new", async () => {
    const repo = repoWith(plan());
    const prs = new FakePullRequests();
    prs.set(PR, { headSha: "1".repeat(40) });
    const toolRun = new FakeToolRun();
    toolRun.setVerdict("ci.yml", { state: "pending" });
    const app = appOver(repo, prs, toolRun);
    const taskId = await openExecute(app, "P1-N002");
    await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Built it; CI is still running.",
      pr: PR,
    });
    expect(toolRun.dispatches).toHaveLength(1);

    toolRun.verdicts.delete("ci.yml"); // now answers passed
    const closed = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Built it; CI finished.",
      pr: PR,
    });
    expect(closed.isError).toBeUndefined();
    expect(toolRun.dispatches).toHaveLength(1);
  });

  it("a recorded failure refuses a later close attempt with no new dispatch (criterion 10)", async () => {
    const repo = repoWith(plan());
    const prs = new FakePullRequests();
    prs.set(PR, { headSha: "1".repeat(40) });
    const toolRun = new FakeToolRun();
    toolRun.setVerdict("ci.yml", {
      state: "failed",
      runUrl: "https://github.com/majodali/x/actions/runs/5",
      conclusion: "failure",
    });
    const app = appOver(repo, prs, toolRun);
    const taskId = await openExecute(app, "P1-N002");
    await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Built it, but CI is red.",
      pr: PR,
    });
    expect(toolRun.dispatches).toHaveLength(1);
    expect(toolRun.reads).toHaveLength(1);

    const refused = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Tried again on the same commit.",
      pr: PR,
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain("ci.yml");
    expect(toolRun.dispatches).toHaveLength(1);
    expect(toolRun.reads).toHaveLength(1);
  });
});

describe("the fifth check: a blocked or needs-judgment close (criterion 11)", () => {
  const PR = `${SERVICE_REPO}#30`;

  it("never refuses for a tool, naming the verdict's absence in the answer", async () => {
    const repo = repoWith(plan());
    const prs = new FakePullRequests();
    prs.set(PR, { headSha: "2".repeat(40) });
    const toolRun = new FakeToolRun();
    const app = appOver(repo, prs, toolRun);
    const taskId = await openExecute(app, "P1-N008");
    const blocked = await call(app, "task_close", {
      taskId,
      status: "blocked",
      summary: "Stuck on something unrelated.",
      pr: PR,
    });
    expect(blocked.isError).toBeUndefined();
    expect(blocked.structuredContent!.toolRunStatuses).toEqual([
      { workflow: "ci.yml", verdict: "not-started" },
    ]);
    expect(toolRun.dispatches).toEqual([]);
  });

  it("names the recorded verdict at a needs-judgment close when one already ran", async () => {
    const repo = repoWith(plan());
    const prs = new FakePullRequests();
    prs.set(PR, { headSha: "2".repeat(40) });
    const toolRun = new FakeToolRun();
    toolRun.setVerdict("ci.yml", {
      state: "failed",
      runUrl: "https://github.com/majodali/x/actions/runs/7",
      conclusion: "failure",
    });
    const app = appOver(repo, prs, toolRun);
    const taskId = await openExecute(app, "P1-N008");
    // A first closed attempt dispatches and fails, recording the
    // verdict; this close's own node offers execute again for the
    // same task (the service's own retry for a failed tool), so a
    // second close, needs-judgment this time, finds it already there.
    await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Built it; CI failed.",
      pr: PR,
    });
    const gated = await call(app, "task_close", {
      taskId,
      status: "needs-judgment",
      summary: "Two readings fit; the owner picks.",
      pr: PR,
      asks: [{ question: "Which reading?", default: "The stricter one" }],
    });
    expect(gated.isError).toBeUndefined();
    expect(gated.structuredContent!.toolRunStatuses).toEqual([
      {
        workflow: "ci.yml",
        verdict: "failed",
        runUrl: "https://github.com/majodali/x/actions/runs/7",
        conclusion: "failure",
      },
    ]);
  });
});

describe("the fifth check: plan, specify and break down closes (criterion 12)", () => {
  it("checks a specify close against no tool, dispatching nothing", async () => {
    const repo = repoWith(plan());
    const toolRun = new FakeToolRun();
    const app = appOver(repo, new FakePullRequests(), toolRun);
    const opened = await call(app, "task_open", {
      nodeId: "P1-N006",
      step: "specify",
      role: "planner",
      taken: "assistant",
      summary: "Specify it.",
    });
    const closed = await call(app, "task_close", {
      taskId: opened.structuredContent!.taskId as string,
      status: "closed",
      summary: "Specified.",
      next: "execute",
      branch: "a-branch",
    });
    expect(closed.isError).toBeUndefined();
    expect(toolRun.dispatches).toEqual([]);
  });

  it("checks a break down close against no tool, dispatching nothing", async () => {
    const repo = repoWith(plan());
    const toolRun = new FakeToolRun();
    const app = appOver(repo, new FakePullRequests(), toolRun);
    const opened = await call(app, "task_open", {
      nodeId: "P1-N007",
      step: "break down",
      role: "planner",
      taken: "assistant",
      summary: "Break it down.",
    });
    const closed = await call(app, "task_close", {
      taskId: opened.structuredContent!.taskId as string,
      status: "closed",
      summary: "Broken down.",
      branch: "a-branch",
    });
    expect(closed.isError).toBeUndefined();
    expect(toolRun.dispatches).toEqual([]);
  });
});

describe("the fifth check: a tool that cannot be started or read (criterion 13)", () => {
  const PR = `${SERVICE_REPO}#40`;

  it("refuses the close naming what was required and what was found, on a failed dispatch", async () => {
    const repo = repoWith(plan());
    const prs = new FakePullRequests();
    prs.set(PR, { headSha: "3".repeat(40) });
    const toolRun = new FakeToolRun();
    toolRun.failDispatch("workflow ci.yml not found on main");
    const app = appOver(repo, prs, toolRun);
    const taskId = await openExecute(app, "P1-N002");
    const refused = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Built it.",
      pr: PR,
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain("ci.yml");
    expect(refused.content[0]!.text).toContain(
      "workflow ci.yml not found on main",
    );
    const t = stateAtHead(repo).tasks.find((x) => x.id === taskId)!;
    expect(t.status).toBe("open");
  });

  it("refuses the close naming what was required and what was found, on a failed read", async () => {
    const repo = repoWith(plan());
    const prs = new FakePullRequests();
    prs.set(PR, { headSha: "3".repeat(40) });
    const toolRun = new FakeToolRun();
    toolRun.failRead("could not read ci.yml's runs: HTTP 500");
    const app = appOver(repo, prs, toolRun);
    const taskId = await openExecute(app, "P1-N002");
    const refused = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Built it.",
      pr: PR,
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain("ci.yml");
    expect(refused.content[0]!.text).toContain("HTTP 500");
  });
});
