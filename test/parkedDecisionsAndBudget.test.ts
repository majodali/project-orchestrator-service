import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../src/httpApp.js";
import { ANSWER_BUDGETS, answerBytes } from "../src/model/answerBudgets.js";
import { checkState } from "../src/model/check.js";
import { StateStore } from "../src/model/store.js";
import type { State } from "../src/model/schema.js";
import { decision, node, stateJson } from "./support/states.js";
import {
  FAKE_MCP_TOKEN,
  FakePullRequests,
  FakeRepository,
  NOW,
  SHA_A,
  viewEnv,
} from "./support/view.js";

/**
 * The parked decision and the node budget (P6-N010, "Criteria of
 * child A — the service"): a parked decision stops no step but
 * defers a verify close's done move and merge until the last one
 * closes; a budget is refused where it would nest.
 */

const ORIGINAL_ENV = { ...process.env };

function repoWith(state: State): FakeRepository {
  const repo = new FakeRepository();
  repo.heads.set("main", SHA_A);
  repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
  return repo;
}

function appOver(repo: FakeRepository, pullRequests = new FakePullRequests()) {
  const store = new StateStore({ reader: repo, writer: repo, now: () => NOW });
  return createApp({ state: { store, now: () => NOW, pullRequests } });
}

const GUARDED = new Set([
  "node_update",
  "node_add",
  "node_remove",
  "decision_open",
  "decision_close",
]);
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

/** A root with one child specified and ready to execute. */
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

beforeEach(() => viewEnv());
afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

/** Drives `plan()`'s P1-N002 through execute to a verify close that
 * finds exactly one open parked decision `onParked`: answers the
 * check node's id and the task that could close it. */
async function toVerifyWithParked(
  app: ReturnType<typeof createApp>,
  repo: FakeRepository,
  parkedCount: 1 | 2,
): Promise<{ checkId: string; verifyTaskId: string }> {
  const opened = await call(app, "task_open", {
    nodeId: "P1-N002",
    step: "execute",
  });
  const execTaskId = opened.structuredContent!.taskId as string;
  const closed = await call(app, "task_close", {
    taskId: execTaskId,
    status: "closed",
    summary: "Built the part.",
    pr: "majodali/project-orchestrator#40",
    asks:
      parkedCount === 2
        ? [
            { question: "First?", default: "yes", parked: true },
            { question: "Second?", default: "yes", parked: true },
          ]
        : [{ question: "Keep this bit?", default: "yes", parked: true }],
  });
  expect(closed.isError).toBeUndefined();
  const afterExecute = stateAtHead(repo);
  const checkId = afterExecute.nodes.find(
    (n) => n.parent === "P1-N002" && n.kind === "check",
  )!.id;
  const verified = await call(app, "task_open", {
    nodeId: checkId,
    step: "verify",
  });
  return {
    checkId,
    verifyTaskId: verified.structuredContent!.taskId as string,
  };
}

describe("a parked decision", () => {
  it("stops no step: task_next and task_open still answer the node (F1)", async () => {
    const state = plan();
    state.decisions.push(
      decision({
        id: "D001",
        node: "P1-N002",
        question: "Keep this?",
        default: "yes",
        parked: true,
      }),
    );
    const repo = repoWith(state);
    const app = appOver(repo);
    const next = await call(app, "task_next", { role: "implementer" });
    expect(
      (next.structuredContent!.next as { node: { id: string } } | null)?.node
        .id,
    ).toBe("P1-N002");
    const opened = await call(app, "task_open", {
      nodeId: "P1-N002",
      step: "execute",
    });
    expect(opened.isError).toBeUndefined();
  });

  it("defers a verify close's done move and merge, holding the check node gated (criterion 3)", async () => {
    const repo = repoWith(plan());
    const pullRequests = new FakePullRequests();
    const app = appOver(repo, pullRequests);
    const { checkId, verifyTaskId } = await toVerifyWithParked(app, repo, 1);

    const verified = await call(app, "task_close", {
      taskId: verifyTaskId,
      status: "closed",
      summary: "Meets its outcome.",
      report: "Checked every criterion by hand: it meets its outcome.",
    });
    expect(verified.isError).toBeUndefined();
    // `nodeStage` is the task's own node, the check node itself: a
    // hold never moves its stage, so it reads "specified" still.
    expect(verified.structuredContent!.nodeStage).toBe("specified");
    expect(pullRequests.merges).toEqual([]);

    const s = stateAtHead(repo);
    expect(s.nodes.find((n) => n.id === "P1-N002")!.stage).toBe("verifying");
    const check = s.nodes.find((n) => n.id === checkId)!;
    expect(check.stage).toBe("specified");
    expect(check.hold).toMatchObject({ kind: "gated" });
    expect(
      checkState(s).findings.filter((f) => f.severity === "violation"),
    ).toEqual([]);
  });

  it("finishes the deferred close once the last parked decision on the node closes (criterion 4)", async () => {
    const repo = repoWith(plan());
    const pullRequests = new FakePullRequests();
    const app = appOver(repo, pullRequests);
    const { verifyTaskId } = await toVerifyWithParked(app, repo, 1);
    await call(app, "task_close", {
      taskId: verifyTaskId,
      status: "closed",
      summary: "Meets its outcome.",
      report: "Checked every criterion by hand: it meets its outcome.",
    });
    const s1 = stateAtHead(repo);
    const parkedId = s1.decisions.find(
      (d) => d.node === "P1-N002" && d.parked === true,
    )!.id;

    const closed = await call(app, "decision_close", {
      decisionId: parkedId,
      chosen: "yes",
    });
    expect(closed.isError).toBeUndefined();
    expect(pullRequests.merges).toEqual(["majodali/project-orchestrator#40"]);

    const s2 = stateAtHead(repo);
    const parent = s2.nodes.find((n) => n.id === "P1-N002")!;
    expect(parent.stage).toBe("done");
    expect(parent.hold).toBeNull();
    const check = s2.nodes.find(
      (n) => n.parent === "P1-N002" && n.kind === "check",
    )!;
    expect(check.stage).toBe("done");
    expect(check.hold).toBeNull();
  });

  it("finishes nothing while a second parked decision stands (criterion 4)", async () => {
    const repo = repoWith(plan());
    const pullRequests = new FakePullRequests();
    const app = appOver(repo, pullRequests);
    const { verifyTaskId } = await toVerifyWithParked(app, repo, 2);
    await call(app, "task_close", {
      taskId: verifyTaskId,
      status: "closed",
      summary: "Meets its outcome.",
      report: "Checked every criterion by hand: it meets its outcome.",
    });
    const s1 = stateAtHead(repo);
    const parked = s1.decisions.filter(
      (d) => d.node === "P1-N002" && d.parked === true,
    );
    expect(parked).toHaveLength(2);

    await call(app, "decision_close", {
      decisionId: parked[0]!.id,
      chosen: "yes",
    });
    expect(pullRequests.merges).toEqual([]);
    const s2 = stateAtHead(repo);
    expect(s2.nodes.find((n) => n.id === "P1-N002")!.stage).toBe("verifying");

    await call(app, "decision_close", {
      decisionId: parked[1]!.id,
      chosen: "yes",
    });
    expect(pullRequests.merges).toEqual(["majodali/project-orchestrator#40"]);
    const s3 = stateAtHead(repo);
    expect(s3.nodes.find((n) => n.id === "P1-N002")!.stage).toBe("done");
  });

  it("refuses node_update to done, and lifting the check node's gated hold, while it stands (criterion 5)", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const { checkId, verifyTaskId } = await toVerifyWithParked(app, repo, 1);
    // Close the verify task, so the check node actually carries the
    // gated hold criterion 3 sets.
    await call(app, "task_close", {
      taskId: verifyTaskId,
      status: "closed",
      summary: "Meets its outcome.",
      report: "Checked every criterion by hand: it meets its outcome.",
    });

    const toDone = await call(app, "node_update", {
      nodeId: "P1-N002",
      reason: "try to finish early",
      stage: "done",
    });
    expect(toDone.isError).toBe(true);
    expect(toDone.content[0]!.text).toContain("parked");

    const liftHold = await call(app, "node_update", {
      nodeId: checkId,
      reason: "try to lift the gated hold",
      hold: null,
    });
    expect(liftHold.isError).toBe(true);
    expect(liftHold.content[0]!.text).toContain("parked");
  });

  it("task_close refuses a parked ask on anything but a closed close (criterion 2)", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const opened = await call(app, "task_open", {
      nodeId: "P1-N002",
      step: "execute",
    });
    const refused = await call(app, "task_close", {
      taskId: opened.structuredContent!.taskId,
      status: "needs-judgment",
      summary: "Cannot finish without the owner.",
      asks: [{ question: "Which way?", default: "a", parked: true }],
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain("closed");
  });

  it("decision_open refuses parking a decision on a done node, naming the stage", async () => {
    const state = plan();
    state.nodes.push(
      node({
        id: "P1-N003",
        title: "The part already finished",
        stage: "done",
        parent: "P1-N001",
        done: "2026-10-01",
      }),
    );
    const repo = repoWith(state);
    const app = appOver(repo);
    const opened = await call(app, "decision_open", {
      nodeId: "P1-N003",
      question: "Keep this?",
      default: "yes",
      parked: true,
    });
    expect(opened.isError).toBe(true);
    expect(opened.content[0]!.text).toContain("done");
  });
});

describe("a node's budget", () => {
  it("is refused with a budgeted ancestor or descendant, naming it (criterion 6)", async () => {
    const state = plan();
    state.nodes.find((n) => n.id === "P1-N001")!.budget = {
      pullRequests: 4,
      until: null,
    };
    const repo = repoWith(state);
    const app = appOver(repo);
    const refused = await call(app, "node_update", {
      nodeId: "P1-N002",
      reason: "try to budget a descendant too",
      budget: { pullRequests: 2, until: null },
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain("P1-N001");
  });

  it("sets and clears on node_update, and is not part of the node's scope", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const set = await call(app, "node_update", {
      nodeId: "P1-N002",
      reason: "give it a budget",
      budget: { pullRequests: 3, until: null },
    });
    expect(set.isError).toBeUndefined();
    let s = stateAtHead(repo);
    expect(s.nodes.find((n) => n.id === "P1-N002")!.budget).toEqual({
      pullRequests: 3,
      until: null,
    });

    const cleared = await call(app, "node_update", {
      nodeId: "P1-N002",
      reason: "clear it",
      budget: null,
    });
    expect(cleared.isError).toBeUndefined();
    s = stateAtHead(repo);
    expect(s.nodes.find((n) => n.id === "P1-N002")!.budget).toBeUndefined();
  });

  it("is refused by the schema with both fields null", async () => {
    const value = {
      schema: 0,
      project: "majodali/project-orchestrator",
      nodes: [
        node({
          id: "P1-N001",
          title: "A node with a broken budget",
          stage: "executing",
          budget: { pullRequests: null, until: null },
        }),
      ],
      tasks: [],
      decisions: [],
    };
    const { state, findings } = checkState(value);
    expect(state).toBeNull();
    expect(findings.some((f) => f.message.includes("neither"))).toBe(true);
  });

  it("stays within task_open's claim envelope for a node under a budget, the size recorded (criterion 12)", async () => {
    const state = plan();
    state.nodes.find((n) => n.id === "P1-N002")!.budget = {
      pullRequests: 4,
      until: "2026-12-31",
    };
    const repo = repoWith(state);
    const app = appOver(repo);
    const opened = await call(app, "task_open", {
      nodeId: "P1-N002",
      step: "execute",
    });
    expect(opened.isError).toBeUndefined();
    const bytes = answerBytes(opened.structuredContent);
    // Recorded whichever way it falls (RU-019): the budget field adds
    // a fixed, small amount to the claim envelope, not one that grows
    // with the plan, so it is measured against the same 24 KB budget
    // the other claims stay inside.
    console.log(
      `task_open's answer for a node under a budget: ${bytes} bytes ` +
        `(budget ${ANSWER_BUDGETS.claimEnvelope.bytes} bytes)`,
    );
    expect(bytes).toBeLessThanOrEqual(ANSWER_BUDGETS.claimEnvelope.bytes);
  });
});
