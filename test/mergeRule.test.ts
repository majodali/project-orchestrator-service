import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../src/httpApp.js";
import {
  attentionReason,
  checkState,
  classifyNode,
  nodesById,
  openTaskByNode,
} from "../src/model/check.js";
import {
  deferredCauses,
  deferredReason,
  effectiveMergeRule,
  parseMergeRuleSetting,
} from "../src/model/loop.js";
import {
  closeDecision,
  nodeActions,
  updateNode,
} from "../src/model/mutations.js";
import { StateStore, journalPathFor } from "../src/model/store.js";
import type { State } from "../src/model/schema.js";
import { ANSWER_BUDGETS, answerBytes } from "../src/model/answerBudgets.js";
import { decision, node, stateJson, task } from "./support/states.js";
import {
  FAKE_MCP_TOKEN,
  FakePullRequests,
  FakeRepository,
  NOW,
  OWNER,
  REPO,
  SHA_A,
  validCookie,
  viewEnv,
} from "./support/view.js";

/**
 * The merge rule on a node (P6-N008, "Criteria of child A — the
 * service and the view"): the `mergeRule` field and the project's own
 * setting, `effectiveMergeRule`, `deferredCauses`, the write guards,
 * the view's and `ownerInstruction`'s whole move through
 * `completeNode`, `merge_rule_check`'s notice of a hand merge, and the
 * `merge-rule-finished` journal line.
 */

const ORIGINAL_ENV = { ...process.env };

function repoWith(state: State, journalLines: string[] = []): FakeRepository {
  const repo = new FakeRepository();
  repo.heads.set("main", SHA_A);
  repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
  if (journalLines.length > 0) {
    repo.setFile(
      SHA_A,
      journalPathFor(NOW),
      journalLines.map((l) => `${l}\n`).join(""),
    );
  }
  return repo;
}

function appOver(repo: FakeRepository, pullRequests = new FakePullRequests()) {
  const store = new StateStore({ reader: repo, writer: repo, now: () => NOW });
  return createApp({ state: { store, now: () => NOW, pullRequests } });
}

/** An app serving both `/mcp` and `/view`, the same store and
 * repository behind each, so a test can drive a node through the task
 * loop with `call` and then act on it as the owner would, through a
 * posted view action. */
function appOverView(
  repo: FakeRepository,
  pullRequests = new FakePullRequests(),
) {
  const store = new StateStore({ reader: repo, writer: repo, now: () => NOW });
  return createApp({
    state: { store, now: () => NOW, pullRequests },
    view: { reader: repo, store, pullRequests, now: () => NOW },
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

function journalLinesAt(repo: FakeRepository): Record<string, unknown>[] {
  const text = repo.files
    .get(repo.heads.get("main")!)!
    .get(journalPathFor(NOW));
  if (!text) return [];
  return text
    .trim()
    .split("\n")
    .filter((l) => l.length > 0)
    .map((l) => JSON.parse(l) as Record<string, unknown>);
}

/** A root with one child specified and ready to execute, as
 * `parkedDecisionsAndBudget.test.ts`'s `plan()` does. */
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
    lines: { P1: { name: "The founding line", purpose: "Everything here." } },
  };
}

beforeEach(() => viewEnv());
afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

describe("the field and the setting (criteria 1, 2)", () => {
  it("validates a state file carrying mergeRule, and materialises it on no existing record", () => {
    const state = plan();
    state.nodes[1]!.mergeRule = "owner-approves";
    expect(checkState(state).findings).toEqual([]);
    expect(Object.hasOwn(state.nodes[0]!, "mergeRule")).toBe(false);
  });

  it("parses the setting: absent is on-green, each named value, and refuses what does not parse or is not named", () => {
    expect(parseMergeRuleSetting(null)).toBe("on-green");
    expect(parseMergeRuleSetting("{}")).toBe("on-green");
    expect(parseMergeRuleSetting('{"mergeRule":"on-green"}')).toBe("on-green");
    expect(parseMergeRuleSetting('{"mergeRule":"owner-approves"}')).toBe(
      "owner-approves",
    );
    expect(() => parseMergeRuleSetting("not json")).toThrow(/not JSON/);
    expect(() => parseMergeRuleSetting("[]")).toThrow(/not a JSON object/);
    expect(() => parseMergeRuleSetting('{"mergeRule":"sometimes"}')).toThrow(
      /"sometimes"/,
    );
  });

  it("resolves the effective rule: the node's own value, else the setting, else on-green", () => {
    const n = plan().nodes[1]!;
    expect(effectiveMergeRule(n)).toBe("on-green");
    expect(effectiveMergeRule(n, "owner-approves")).toBe("owner-approves");
    n.mergeRule = "owner-approves";
    expect(effectiveMergeRule(n, "on-green")).toBe("owner-approves");
  });
});

describe("who may write it (criterion 3, D433)", () => {
  it("node_update: a task may raise to owner-approves but not lower it", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const opened = await call(app, "task_open", {
      nodeId: "P1-N002",
      step: "execute",
    });
    const taskId = opened.structuredContent!.taskId as string;

    const raised = await call(app, "node_update", {
      nodeId: "P1-N002",
      reason: "raise the bar",
      mergeRule: "owner-approves",
      task: taskId,
    });
    expect(raised.isError).toBeUndefined();
    expect(
      stateAtHead(repo).nodes.find((n) => n.id === "P1-N002")!.mergeRule,
    ).toBe("owner-approves");

    const lowered = await call(app, "node_update", {
      nodeId: "P1-N002",
      reason: "try to lower it",
      mergeRule: "on-green",
      task: taskId,
    });
    expect(lowered.isError).toBe(true);
    expect(lowered.content[0]!.text).toContain("owner-approves");

    const cleared = await call(app, "node_update", {
      nodeId: "P1-N002",
      reason: "try to clear it",
      mergeRule: null,
      task: taskId,
    });
    expect(cleared.isError).toBe(true);
  });

  it("node_update: the owner's instruction may lower or clear it", async () => {
    const state = plan();
    state.nodes[1]!.mergeRule = "owner-approves";
    const repo = repoWith(state);
    const app = appOver(repo);
    // No `task` given: `withAuthority` supplies `ownerInstruction`.
    const lowered = await call(app, "node_update", {
      nodeId: "P1-N002",
      reason: "the owner lowers it",
      mergeRule: "on-green",
    });
    expect(lowered.isError).toBeUndefined();
    expect(
      stateAtHead(repo).nodes.find((n) => n.id === "P1-N002")!.mergeRule,
    ).toBe("on-green");

    const cleared = await call(app, "node_update", {
      nodeId: "P1-N002",
      reason: "the owner clears it",
      mergeRule: null,
    });
    expect(cleared.isError).toBeUndefined();
    expect(
      stateAtHead(repo).nodes.find((n) => n.id === "P1-N002")!.mergeRule,
    ).toBeUndefined();
  });

  it("node_add: a task may set owner-approves but not on-green", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const opened = await call(app, "task_open", {
      nodeId: "P1-N002",
      step: "execute",
    });
    const taskId = opened.structuredContent!.taskId as string;

    const refused = await call(app, "node_add", {
      parentId: "P1-N001",
      title: "A sibling node",
      outcome: "The sibling exists.",
      mergeRule: "on-green",
      task: taskId,
    });
    expect(refused.isError).toBe(true);

    const raised = await call(app, "node_add", {
      parentId: "P1-N001",
      title: "A sibling node",
      outcome: "The sibling exists.",
      mergeRule: "owner-approves",
      task: taskId,
    });
    expect(raised.isError).toBeUndefined();
    const added = stateAtHead(repo).nodes.find(
      (n) => n.title === "A sibling node",
    )!;
    expect(added.mergeRule).toBe("owner-approves");
  });
});

describe("mergeRule is not part of a node's scope (criterion 4)", () => {
  it("an execute task closes closed across a mergeRule change made mid-task", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const opened = await call(app, "task_open", {
      nodeId: "P1-N002",
      step: "execute",
    });
    const taskId = opened.structuredContent!.taskId as string;
    const raised = await call(app, "node_update", {
      nodeId: "P1-N002",
      reason: "the owner raises it mid-task",
      mergeRule: "owner-approves",
    });
    expect(raised.isError).toBeUndefined();
    const closed = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Built the part.",
      pr: "majodali/project-orchestrator#40",
    });
    expect(closed.isError).toBeUndefined();
    expect(closed.structuredContent!.status).toBe("closed");
  });
});

/** Drives `plan()`'s P1-N002, whose `mergeRule` is `owner-approves`,
 * through execute to a closed verify. */
async function toVerifiedOwnerApproves(
  app: ReturnType<typeof createApp>,
  repo: FakeRepository,
): Promise<{ checkId: string; stop: string | null }> {
  const opened = await call(app, "task_open", {
    nodeId: "P1-N002",
    step: "execute",
  });
  const execTaskId = opened.structuredContent!.taskId as string;
  const closedExec = await call(app, "task_close", {
    taskId: execTaskId,
    status: "closed",
    summary: "Built the part.",
    pr: "majodali/project-orchestrator#40",
  });
  expect(closedExec.isError).toBeUndefined();
  const afterExecute = stateAtHead(repo);
  const checkId = afterExecute.nodes.find(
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
  return {
    checkId,
    stop: closedVerify.structuredContent!.stop as string | null,
  };
}

function planWithRule(): State {
  const state = plan();
  state.nodes[1]!.mergeRule = "owner-approves";
  return state;
}

describe("a verify close on an owner-approves node (criteria 5, 9, 10, 12, 13)", () => {
  it("merges no pull request, marks nothing done, holds the check node gated naming the rule, and answers stop", async () => {
    const repo = repoWith(planWithRule());
    const pullRequests = new FakePullRequests();
    const app = appOver(repo, pullRequests);
    const { checkId, stop } = await toVerifiedOwnerApproves(app, repo);

    expect(pullRequests.merges).toEqual([]);
    const s = stateAtHead(repo);
    const parent = s.nodes.find((n) => n.id === "P1-N002")!;
    expect(parent.stage).toBe("verifying");
    const check = s.nodes.find((n) => n.id === checkId)!;
    expect(check.stage).toBe("specified");
    expect(check.hold).toEqual({
      kind: "gated",
      reason: "held for: the merge rule owner-approves on P1-N002",
    });
    expect(
      checkState(s).findings.filter((f) => f.severity === "violation"),
    ).toEqual([]);
    // The close is never refused for the deferral, and names the
    // accept rather than leaving the session with nothing to go on.
    expect(stop).toBe(
      "P1-N002 is verified and waits for your accept (merge rule owner-approves)",
    );
  });

  it("classifies the node gated, both for the merge rule and for a parked decision (F5, criterion 12)", async () => {
    const repo = repoWith(planWithRule());
    const app = appOver(repo);
    await toVerifiedOwnerApproves(app, repo);

    const read = await call(app, "plan_read", { node: "P1-N002" });
    expect((read.structuredContent!.node as { class: string }).class).toBe(
      "gated",
    );

    const s = stateAtHead(repo);
    const check = s.nodes.find(
      (n) => n.parent === "P1-N002" && n.kind === "check",
    )!;
    const byId = new Map(s.nodes.map((n) => [n.id, n]));
    const parent = byId.get("P1-N002")!;
    // F5: the hold lives on the check child, not the node itself, so
    // the panel must read it through `byId` rather than `node.hold`.
    expect(parent.hold).toBeNull();
    expect(attentionReason(parent, byId)).toBe(check.hold!.reason);
  });
});

describe("the claim's answer (criterion 10)", () => {
  it("names no mergeRule for a plan step, and the effective rule for execute and verify", async () => {
    const identified: State = {
      schema: 0,
      project: "majodali/project-orchestrator",
      nodes: [
        node({
          id: "P1-N001",
          title: "The line of work",
          stage: "identified",
          outcome: null,
        }),
      ],
      tasks: [],
      decisions: [],
    };
    const app1 = appOver(repoWith(identified));
    const next = await call(app1, "task_next", { role: "planner" });
    const brief = next.structuredContent!.next as Record<string, unknown>;
    expect(brief.step).toBe("plan");
    expect(brief.mergeRule).toBeUndefined();

    const app2 = appOver(repoWith(planWithRule()));
    const opened = await call(app2, "task_open", {
      nodeId: "P1-N002",
      step: "execute",
    });
    expect(opened.structuredContent!.mergeRule).toBe("owner-approves");
  });

  it("carries the effective rule in the verify step's claim too, within the claim's own budget", async () => {
    const repo = repoWith(planWithRule());
    const app = appOver(repo);
    const opened = await call(app, "task_open", {
      nodeId: "P1-N002",
      step: "execute",
    });
    await call(app, "task_close", {
      taskId: opened.structuredContent!.taskId as string,
      status: "closed",
      summary: "Built the part.",
      pr: "majodali/project-orchestrator#40",
    });
    const checkId = stateAtHead(repo).nodes.find(
      (n) => n.parent === "P1-N002" && n.kind === "check",
    )!.id;
    const openedVerify = await call(app, "task_open", {
      nodeId: checkId,
      step: "verify",
    });
    expect(openedVerify.structuredContent!.mergeRule).toBe("owner-approves");
    expect(answerBytes(openedVerify.structuredContent)).toBeLessThanOrEqual(
      ANSWER_BUDGETS.claimEnvelope.bytes,
    );
  });
});

describe("the whole move (criterion 6, F3)", () => {
  it("the view's accept merges, lifts the hold, marks done with the climb, through completeNode", async () => {
    const repo = repoWith(planWithRule());
    const pullRequests = new FakePullRequests();
    const app = appOver(repo, pullRequests);
    const { checkId } = await toVerifiedOwnerApproves(app, repo);

    // The view calls `updateNode` directly, with no task and no
    // ownerInstruction (src/view/routes.ts): reproduced here at the
    // model layer, which is exactly what that route calls.
    const state = stateAtHead(repo);
    const applied = updateNode(
      state,
      { nodeId: "P1-N002", reason: "Accept the review: done", stage: "done" },
      "2026-10-30",
      "2026-10-30T00:00:00Z",
      "owner-approves",
    );
    expect(applied.changes).toContain("P1-N002 done 2026-10-30");
    const check = state.nodes.find((n) => n.id === checkId)!;
    expect(check.stage).toBe("done");
    expect(check.hold).toBeNull();
    const parent = state.nodes.find((n) => n.id === "P1-N002")!;
    expect(parent.stage).toBe("done");
    // P1-N001 is broken-down with its one child now done: it climbs
    // into verifying with its own check node.
    expect(parent.hold).toBeNull();
    const grandparent = state.nodes.find((n) => n.id === "P1-N001")!;
    expect(grandparent.stage).toBe("verifying");
  });

  it("refuses node_update to done under a task alone, naming the rule; the owner's instruction does the whole move", async () => {
    const state = planWithRule();
    state.nodes.push(
      node({
        id: "P1-N777",
        title: "An unrelated sibling part",
        stage: "specified",
        parent: "P1-N001",
      }),
    );
    const repo = repoWith(state);
    const pullRequests = new FakePullRequests();
    const app = appOver(repo, pullRequests);
    await toVerifiedOwnerApproves(app, repo);

    // Any open task authorizes a write, structurally, whichever node
    // it is on: this one is on an unrelated sibling.
    const sideTask = await call(app, "task_open", {
      nodeId: "P1-N777",
      step: "execute",
    });
    const refused = await call(app, "node_update", {
      nodeId: "P1-N002",
      reason: "try to finish under a task",
      stage: "done",
      task: sideTask.structuredContent!.taskId as string,
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain("owner-approves");

    const instructed = await call(app, "node_update", {
      nodeId: "P1-N002",
      reason: "the owner finishes it",
      stage: "done",
      ownerInstruction: "finish P1-N002 now",
    });
    expect(instructed.isError).toBeUndefined();
    expect(pullRequests.merges).toEqual(["majodali/project-orchestrator#40"]);
    const s = stateAtHead(repo);
    expect(s.nodes.find((n) => n.id === "P1-N002")!.stage).toBe("done");

    const lines = journalLinesAt(repo);
    expect(
      lines.some(
        (l) =>
          l.event === "merge-rule-finished" &&
          l.node === "P1-N002" &&
          l.rule === "owner-approves" &&
          l.path === "instruction",
      ),
    ).toBe(true);
  });
});

describe("the view resolves the project's own setting too (criteria 2, 6)", () => {
  /** A check node held gated by the merge rule, with the resolving
   * node carrying no `mergeRule` of its own: only a project setting
   * (never recorded on the node) names `owner-approves`. Built by
   * hand, as "classifyNode's gated check child" does, rather than
   * through the task loop, since the loop's own MCP tools already
   * resolve the setting correctly (T625) — this is about callers
   * that read `node.mergeRule` alone. */
  function settingOnlyGatedState(): State {
    const state = plan();
    const parent = state.nodes.find((n) => n.id === "P1-N002")!;
    parent.stage = "verifying";
    state.nodes.push(
      node({
        id: "P1-N900",
        kind: "check",
        title: "Verification of The part to build",
        stage: "specified",
        parent: "P1-N002",
        hold: {
          kind: "gated",
          reason: "held for: the merge rule owner-approves on P1-N002",
        },
      }),
    );
    return state;
  }

  it("nodeActions offers lift-hold with no setting resolved, and withholds it once it is (no lift test, T640)", () => {
    const state = settingOnlyGatedState();
    const check = state.nodes.find((n) => n.id === "P1-N900")!;
    // The node's own `mergeRule` is unset, so with no setting passed,
    // `deferredCauses` under-reports: the gated hold reads as if
    // nothing deferred it, and `lift-hold` is wrongly offered.
    expect(nodeActions(check, state)).toContain("lift-hold");
    expect(nodeActions(check, state, "owner-approves")).not.toContain(
      "lift-hold",
    );
  });

  it("the view refuses a posted lift-hold on a check node the project's setting alone gates", async () => {
    const repo = repoWith(settingOnlyGatedState());
    repo.setFile(
      SHA_A,
      "orchestration/orchestrator.json",
      JSON.stringify({ mergeRule: "owner-approves" }),
    );
    const app = appOverView(repo);
    const res = await postView(
      app,
      `/view/${OWNER}/${REPO}/node/P1-N900/action`,
      { action: "lift-hold", note: "" },
    );
    expect(res.status).toBe(404);
    const text = await res.text();
    expect(text).toContain("owner-approves");
    const s = stateAtHead(repo);
    expect(s.nodes.find((n) => n.id === "P1-N900")!.hold).toEqual({
      kind: "gated",
      reason: "held for: the merge rule owner-approves on P1-N002",
    });
  });
});

describe("the accept path's journal line (criterion 13)", () => {
  it("the view's accept-review action appends merge-rule-finished with path accept", async () => {
    const repo = repoWith(planWithRule());
    const pullRequests = new FakePullRequests();
    const app = appOverView(repo, pullRequests);
    await toVerifiedOwnerApproves(app, repo);

    const res = await postView(
      app,
      `/view/${OWNER}/${REPO}/node/P1-N002/action`,
      { action: "accept-review", note: "" },
    );
    expect(res.status).toBe(200);
    expect(pullRequests.merges).toEqual(["majodali/project-orchestrator#40"]);
    const s = stateAtHead(repo);
    expect(s.nodes.find((n) => n.id === "P1-N002")!.stage).toBe("done");

    const lines = journalLinesAt(repo);
    expect(
      lines.some(
        (l) =>
          l.event === "merge-rule-finished" &&
          l.node === "P1-N002" &&
          l.rule === "owner-approves" &&
          l.path === "accept",
      ),
    ).toBe(true);
  });
});

describe("merge_rule_check, the notice of a hand merge (criterion 7)", () => {
  it("finishes a held node whose pull request is merged, and leaves one unmerged held", async () => {
    const stateA = planWithRule();
    stateA.nodes.push(
      node({
        id: "P1-N010",
        title: "A second owner-approves part",
        stage: "specified",
        parent: "P1-N001",
        mergeRule: "owner-approves",
      }),
      node({
        id: "P1-N011",
        title: "A third owner-approves part, no pull request yet",
        stage: "specified",
        parent: "P1-N001",
        mergeRule: "owner-approves",
      }),
    );
    const repo = repoWith(stateA);
    const pullRequests = new FakePullRequests();
    const app = appOver(repo, pullRequests);

    await toVerifiedOwnerApproves(app, repo);

    const opened10 = await call(app, "task_open", {
      nodeId: "P1-N010",
      step: "execute",
    });
    await call(app, "task_close", {
      taskId: opened10.structuredContent!.taskId as string,
      status: "closed",
      summary: "Built.",
      pr: "majodali/project-orchestrator#41",
    });
    const checkId10 = stateAtHead(repo).nodes.find(
      (n) => n.parent === "P1-N010" && n.kind === "check",
    )!.id;
    const openedVerify10 = await call(app, "task_open", {
      nodeId: checkId10,
      step: "verify",
    });
    await call(app, "task_close", {
      taskId: openedVerify10.structuredContent!.taskId as string,
      status: "closed",
      summary: "Meets its outcome.",
      report: "Checked every criterion by hand: it meets its outcome.",
    });

    // P1-N002's pull request merges by hand on GitHub; P1-N010's does
    // not; P1-N011 never left execute, so it carries no gated check
    // node at all and is not among the candidates.
    pullRequests.set("majodali/project-orchestrator#40", {
      merged: true,
      open: false,
    });

    const checked = await call(app, "merge_rule_check");
    expect(checked.isError).toBeUndefined();
    expect(checked.structuredContent!.finished).toEqual(["P1-N002"]);
    expect(checked.structuredContent!.stillHeld).toEqual(["P1-N010"]);

    const s = stateAtHead(repo);
    expect(s.nodes.find((n) => n.id === "P1-N002")!.stage).toBe("done");
    expect(s.nodes.find((n) => n.id === "P1-N010")!.stage).toBe("verifying");

    const lines = journalLinesAt(repo);
    expect(
      lines.some(
        (l) =>
          l.event === "merge-rule-finished" &&
          l.node === "P1-N002" &&
          l.path === "hand-merge",
      ),
    ).toBe(true);
  });

  it("leaves a node whose pull request was closed unmerged held, and one with no pull request at all held (criterion 7)", async () => {
    const stateA = planWithRule();
    stateA.nodes.push(
      node({
        id: "P1-N020",
        title: "A part whose pull request was closed unmerged",
        stage: "specified",
        parent: "P1-N001",
        mergeRule: "owner-approves",
      }),
      node({
        id: "P1-N021",
        title: "A part that reached verifying with no pull request",
        stage: "specified",
        parent: "P1-N001",
        mergeRule: "owner-approves",
      }),
    );
    const repo = repoWith(stateA);
    const pullRequests = new FakePullRequests();
    const app = appOver(repo, pullRequests);

    const opened20 = await call(app, "task_open", {
      nodeId: "P1-N020",
      step: "execute",
    });
    await call(app, "task_close", {
      taskId: opened20.structuredContent!.taskId as string,
      status: "closed",
      summary: "Built.",
      pr: "majodali/project-orchestrator#51",
    });
    const checkId20 = stateAtHead(repo).nodes.find(
      (n) => n.parent === "P1-N020" && n.kind === "check",
    )!.id;
    const openedVerify20 = await call(app, "task_open", {
      nodeId: checkId20,
      step: "verify",
    });
    await call(app, "task_close", {
      taskId: openedVerify20.structuredContent!.taskId as string,
      status: "closed",
      summary: "Meets its outcome.",
      report: "Checked every criterion by hand: it meets its outcome.",
    });
    // Closed on GitHub, never merged: `merge_rule_check` reads this
    // ref's own `merged` field directly (F7), never `ensureMerged`,
    // which would throw for a ref closed unmerged.
    pullRequests.set("majodali/project-orchestrator#51", {
      open: false,
      merged: false,
    });

    const opened21 = await call(app, "task_open", {
      nodeId: "P1-N021",
      step: "execute",
    });
    await call(app, "task_close", {
      taskId: opened21.structuredContent!.taskId as string,
      status: "closed",
      summary: "Built, no pull request opened yet.",
    });
    const checkId21 = stateAtHead(repo).nodes.find(
      (n) => n.parent === "P1-N021" && n.kind === "check",
    )!.id;
    const openedVerify21 = await call(app, "task_open", {
      nodeId: checkId21,
      step: "verify",
    });
    await call(app, "task_close", {
      taskId: openedVerify21.structuredContent!.taskId as string,
      status: "closed",
      summary: "Meets its outcome.",
      report: "Checked every criterion by hand: it meets its outcome.",
    });

    const checked = await call(app, "merge_rule_check");
    expect(checked.isError).toBeUndefined();
    expect(checked.structuredContent!.finished).toEqual([]);
    expect(checked.structuredContent!.stillHeld).toEqual(
      expect.arrayContaining(["P1-N020", "P1-N021"]),
    );
    const s = stateAtHead(repo);
    expect(s.nodes.find((n) => n.id === "P1-N020")!.stage).toBe("verifying");
    expect(s.nodes.find((n) => n.id === "P1-N021")!.stage).toBe("verifying");
  });

  it("does not hold a node for a superseded pull request, merged or not (P2-N255)", async () => {
    const repo = repoWith(planWithRule());
    const pullRequests = new FakePullRequests();
    const app = appOver(repo, pullRequests);

    const opened = await call(app, "task_open", {
      nodeId: "P1-N002",
      step: "execute",
    });
    await call(app, "task_close", {
      taskId: opened.structuredContent!.taskId as string,
      status: "closed",
      summary: "Built.",
      pr: "majodali/project-orchestrator#61",
    });
    const checkId = stateAtHead(repo).nodes.find(
      (n) => n.parent === "P1-N002" && n.kind === "check",
    )!.id;
    const openedVerify = await call(app, "task_open", {
      nodeId: checkId,
      step: "verify",
    });
    await call(app, "task_close", {
      taskId: openedVerify.structuredContent!.taskId as string,
      status: "blocked",
      summary: "No tests.",
      report: "The outcome is not met: no tests cover the new code.",
    });
    // The rework: a new pull request of its own, superseding the one
    // the failed round left behind.
    const reopened = await call(app, "task_open", {
      nodeId: "P1-N002",
      step: "execute",
    });
    const reclosed = await call(app, "task_close", {
      taskId: reopened.structuredContent!.taskId as string,
      status: "closed",
      summary: "Opened a new pull request; the old one is superseded.",
      pr: "majodali/project-orchestrator#62",
    });
    expect(reclosed.structuredContent!.supersededPullRequest).toBe(
      "majodali/project-orchestrator#61",
    );
    const checkId2 = stateAtHead(repo).nodes.find(
      (n) => n.parent === "P1-N002" && n.kind === "check" && n.stage !== "done",
    )!.id;
    const openedVerify2 = await call(app, "task_open", {
      nodeId: checkId2,
      step: "verify",
    });
    const closedVerify2 = await call(app, "task_close", {
      taskId: openedVerify2.structuredContent!.taskId as string,
      status: "closed",
      summary: "Meets its outcome.",
      report: "Checked every criterion by hand: it meets its outcome.",
    });
    expect(closedVerify2.isError).toBeUndefined();

    // The newest pull request merges by hand on GitHub; the
    // superseded one, closed by the rework's own close, never merges.
    pullRequests.set("majodali/project-orchestrator#62", {
      merged: true,
      open: false,
    });

    const checked = await call(app, "merge_rule_check");
    expect(checked.isError).toBeUndefined();
    expect(checked.structuredContent!.finished).toEqual(["P1-N002"]);
    expect(checked.structuredContent!.stillHeld).toEqual([]);
    expect(stateAtHead(repo).nodes.find((n) => n.id === "P1-N002")!.stage).toBe(
      "done",
    );
  });

  it("is a no-op where nothing is held for the merge rule", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const checked = await call(app, "merge_rule_check");
    expect(checked.isError).toBeUndefined();
    expect(checked.structuredContent!.finished).toEqual([]);
    expect(checked.structuredContent!.stillHeld).toEqual([]);
  });

  /** A node held gated for the merge rule, with its check child. The
   * caller pushes the check's own closed verify task(s). */
  function heldNode(nodeId: string, checkId: string) {
    return [
      node({
        id: nodeId,
        title: `Held part ${nodeId}`,
        stage: "verifying",
        parent: "P1-N001",
        mergeRule: "owner-approves",
      }),
      node({
        id: checkId,
        kind: "check",
        title: `Verification of held part ${nodeId}`,
        stage: "specified",
        parent: nodeId,
        hold: {
          kind: "gated",
          reason: `held for: the merge rule owner-approves on ${nodeId}`,
        },
      }),
    ];
  }

  it("orders held nodes oldest hold first, by the check node's last closed task, not its first (T780)", async () => {
    const state = plan();
    state.nodes = [state.nodes[0]!, ...heldNode("P1-N010", "P1-N910")];
    state.nodes.push(...heldNode("P1-N020", "P1-N920"));
    state.tasks.push(
      // P1-N910 (P1-N010's check) failed verification twice: an early
      // round and a later one. Reading the first closed task, as the
      // bug did, reads this node as held since the early round, long
      // before P1-N020 ever held; reading the last reads it as held
      // since the later round, after P1-N020.
      task({
        id: "T200",
        node: "P1-N910",
        step: "verify",
        closed: "2026-10-30T10:00:00Z",
      }),
      task({
        id: "T201",
        node: "P1-N910",
        step: "verify",
        closed: "2026-11-05T10:00:00Z",
      }),
      task({
        id: "T210",
        node: "P1-N920",
        step: "verify",
        closed: "2026-11-01T10:00:00Z",
      }),
    );
    const repo = repoWith(state);
    const app = appOver(repo);

    const checked = await call(app, "merge_rule_check");
    expect(checked.isError).toBeUndefined();
    expect(checked.structuredContent!.finished).toEqual([]);
    // P1-N020 (held since 2026-11-01) is older than P1-N010's real
    // hold (since its last closed verify, 2026-11-05), so it sorts
    // first.
    expect(checked.structuredContent!.stillHeld).toEqual([
      "P1-N020",
      "P1-N010",
    ]);
  });

  it("examines at most ten held nodes a pass, oldest first, leaving the newest for the next (criterion 7)", async () => {
    const state = plan();
    state.nodes = [state.nodes[0]!];
    state.tasks = [];
    const ids: string[] = [];
    for (let i = 0; i < 11; i++) {
      const nodeId = `P1-N0${10 + i}`;
      const checkId = `P1-N9${10 + i}`;
      ids.push(nodeId);
      state.nodes.push(...heldNode(nodeId, checkId));
      state.tasks.push(
        task({
          id: `T3${String(i).padStart(2, "0")}`,
          node: checkId,
          step: "verify",
          closed: `2026-11-${String(i + 1).padStart(2, "0")}T10:00:00Z`,
        }),
      );
    }
    const repo = repoWith(state);
    const app = appOver(repo);

    const checked = await call(app, "merge_rule_check");
    expect(checked.isError).toBeUndefined();
    expect(checked.structuredContent!.finished).toEqual([]);
    // The ten oldest holds (ids[0..9]) are examined; the newest
    // (ids[10], held since 2026-11-11) is left for the next pass.
    expect(checked.structuredContent!.stillHeld).toEqual(ids.slice(0, 10));
  });
});

describe("composing with a parked decision (criterion 9, F4)", () => {
  it("closing the last parked decision finishes nothing while the merge rule still stands", async () => {
    const repo = repoWith(planWithRule());
    const pullRequests = new FakePullRequests();
    const app = appOver(repo, pullRequests);

    const opened = await call(app, "task_open", {
      nodeId: "P1-N002",
      step: "execute",
    });
    const execTaskId = opened.structuredContent!.taskId as string;
    await call(app, "task_close", {
      taskId: execTaskId,
      status: "closed",
      summary: "Built the part.",
      pr: "majodali/project-orchestrator#40",
      asks: [{ question: "Keep this bit?", default: "yes", parked: true }],
    });
    const afterExecute = stateAtHead(repo);
    const checkId = afterExecute.nodes.find(
      (n) => n.parent === "P1-N002" && n.kind === "check",
    )!.id;
    const openedVerify = await call(app, "task_open", {
      nodeId: checkId,
      step: "verify",
    });
    await call(app, "task_close", {
      taskId: openedVerify.structuredContent!.taskId as string,
      status: "closed",
      summary: "Meets its outcome.",
      report: "Checked every criterion by hand: it meets its outcome.",
    });

    const s1 = stateAtHead(repo);
    const check = s1.nodes.find((n) => n.id === checkId)!;
    const parkedIdBefore = s1.decisions.find(
      (d) => d.node === "P1-N002" && d.parked === true,
    )!.id;
    expect(check.hold!.reason).toBe(
      `held for: parked decision(s) ${parkedIdBefore} open on P1-N002; the merge rule owner-approves on P1-N002`,
    );
    const parkedId = s1.decisions.find(
      (d) => d.node === "P1-N002" && d.parked === true,
    )!.id;

    const closed = await call(app, "decision_close", {
      decisionId: parkedId,
      chosen: "yes",
    });
    expect(closed.isError).toBeUndefined();
    expect(pullRequests.merges).toEqual([]);
    const s2 = stateAtHead(repo);
    expect(s2.nodes.find((n) => n.id === "P1-N002")!.stage).toBe("verifying");
    // The decision closed, but the merge rule still stands: the node
    // stays held gated, under the same reason text (criterion 9
    // recomputes the move's condition, not the hold's own words).
    const check2 = s2.nodes.find((n) => n.id === checkId)!;
    expect(check2.hold?.kind).toBe("gated");
    expect(check2.hold?.reason).toContain(
      "the merge rule owner-approves on P1-N002",
    );
  });
});

describe("deferredCauses and its stable reason text (criterion 9)", () => {
  it("composes a parked decision and the merge rule in order", () => {
    const state = planWithRule();
    state.decisions.push(
      decision({
        id: "D900",
        node: "P1-N002",
        question: "Keep this?",
        default: "yes",
        parked: true,
      }),
    );
    const node2 = state.nodes.find((n) => n.id === "P1-N002")!;
    const causes = deferredCauses(state, node2);
    expect(causes).toEqual([
      "parked decision(s) D900 open on P1-N002",
      "the merge rule owner-approves on P1-N002",
    ]);
    expect(deferredReason(causes)).toBe(
      "held for: parked decision(s) D900 open on P1-N002; the merge rule owner-approves on P1-N002",
    );
  });
});

describe("a node carrying no mergeRule behaves exactly as today (criterion 11)", () => {
  it("a verify close merges the node's pull requests and marks it done", async () => {
    const repo = repoWith(plan());
    const pullRequests = new FakePullRequests();
    const app = appOver(repo, pullRequests);
    await toVerifiedOwnerApproves(app, repo);
    expect(pullRequests.merges).toEqual(["majodali/project-orchestrator#40"]);
    const s = stateAtHead(repo);
    expect(s.nodes.find((n) => n.id === "P1-N002")!.stage).toBe("done");
  });
});

describe("a verify close whose pull request is already merged (criterion 8)", () => {
  it("still does the done move in that commit, with no merge call", async () => {
    const repo = repoWith(plan());
    const pullRequests = new FakePullRequests();
    const app = appOver(repo, pullRequests);
    const opened = await call(app, "task_open", {
      nodeId: "P1-N002",
      step: "execute",
    });
    await call(app, "task_close", {
      taskId: opened.structuredContent!.taskId as string,
      status: "closed",
      summary: "Built the part.",
      pr: "majodali/project-orchestrator#40",
    });
    // Merged by hand on GitHub before the verify close runs:
    // `ensureMerged` answers `already` for it rather than merging it
    // again (F7), and the done move still runs in the verify's own
    // commit.
    pullRequests.set("majodali/project-orchestrator#40", {
      open: false,
      merged: true,
    });
    const checkId = stateAtHead(repo).nodes.find(
      (n) => n.parent === "P1-N002" && n.kind === "check",
    )!.id;
    const openedVerify = await call(app, "task_open", {
      nodeId: checkId,
      step: "verify",
    });
    const closedVerify = await call(app, "task_close", {
      taskId: openedVerify.structuredContent!.taskId as string,
      status: "closed",
      summary: "Meets its outcome.",
      report: "Checked every criterion by hand: it meets its outcome.",
    });
    expect(closedVerify.isError).toBeUndefined();
    expect(pullRequests.merges).toEqual([]);
    const s = stateAtHead(repo);
    expect(s.nodes.find((n) => n.id === "P1-N002")!.stage).toBe("done");
  });
});

/** `planWithRule()`'s P1-N002, already `verifying` with a check node
 * `specified` and ready, carrying one closed execute task per `prs`
 * entry (empty for none). Builds the state directly, as
 * `previewDispatch.test.ts`'s "dispatches each of a node's several
 * pull requests" does, rather than driving a rework through the
 * loop. */
function verifyingWithChecks(prs: string[]): State {
  const state = planWithRule();
  state.nodes[1]!.stage = "verifying";
  state.tasks.push(
    ...prs.map((ref, i) =>
      task({ id: `T10${i}`, node: "P1-N002", pr: ref, step: "execute" }),
    ),
  );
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
  return state;
}

describe("a verify close on an owner-approves node whose pull requests are already merged (criterion 8)", () => {
  it("does the done move in that commit, with no merge call, when every pull request is already merged", async () => {
    const PR = "majodali/project-orchestrator#40";
    const repo = repoWith(verifyingWithChecks([PR]));
    const pullRequests = new FakePullRequests();
    pullRequests.set(PR, { open: false, merged: true });
    const app = appOver(repo, pullRequests);
    const opened = await call(app, "task_open", {
      nodeId: "P1-N003",
      step: "verify",
    });
    const closed = await call(app, "task_close", {
      taskId: opened.structuredContent!.taskId as string,
      status: "closed",
      summary: "Meets its outcome.",
      report: "Checked every criterion by hand: it meets its outcome.",
    });
    expect(closed.isError).toBeUndefined();
    expect(pullRequests.merges).toEqual([]);
    const s = stateAtHead(repo);
    expect(s.nodes.find((n) => n.id === "P1-N002")!.stage).toBe("done");
    const check = s.nodes.find((n) => n.id === "P1-N003")!;
    expect(check.stage).toBe("done");
    expect(check.hold).toBeNull();
  });

  it("keeps today's behaviour, held gated, when one pull request among several is not yet merged", async () => {
    const MERGED_PR = "majodali/project-orchestrator#40";
    const UNMERGED_PR = "majodali/project-orchestrator#41";
    const repo = repoWith(verifyingWithChecks([MERGED_PR, UNMERGED_PR]));
    const pullRequests = new FakePullRequests();
    pullRequests.set(MERGED_PR, { open: false, merged: true });
    // UNMERGED_PR is left at FakePullRequests' default: open, unmerged.
    const app = appOver(repo, pullRequests);
    const opened = await call(app, "task_open", {
      nodeId: "P1-N003",
      step: "verify",
    });
    const closed = await call(app, "task_close", {
      taskId: opened.structuredContent!.taskId as string,
      status: "closed",
      summary: "Meets its outcome.",
      report: "Checked every criterion by hand: it meets its outcome.",
    });
    expect(closed.isError).toBeUndefined();
    expect(pullRequests.merges).toEqual([]);
    const s = stateAtHead(repo);
    expect(s.nodes.find((n) => n.id === "P1-N002")!.stage).toBe("verifying");
    const check = s.nodes.find((n) => n.id === "P1-N003")!;
    expect(check.hold).toEqual({
      kind: "gated",
      reason: "held for: the merge rule owner-approves on P1-N002",
    });
  });

  it("keeps today's behaviour, held gated, for a node with no pull request", async () => {
    const repo = repoWith(verifyingWithChecks([]));
    const pullRequests = new FakePullRequests();
    const app = appOver(repo, pullRequests);
    const opened = await call(app, "task_open", {
      nodeId: "P1-N003",
      step: "verify",
    });
    const closed = await call(app, "task_close", {
      taskId: opened.structuredContent!.taskId as string,
      status: "closed",
      summary: "Meets its outcome.",
      report: "Checked every criterion by hand: it meets its outcome.",
    });
    expect(closed.isError).toBeUndefined();
    const s = stateAtHead(repo);
    expect(s.nodes.find((n) => n.id === "P1-N002")!.stage).toBe("verifying");
    const check = s.nodes.find((n) => n.id === "P1-N003")!;
    expect(check.hold?.kind).toBe("gated");
  });

  it("still holds gated when a parked decision is also open, even with every pull request merged", async () => {
    const PR = "majodali/project-orchestrator#40";
    const state = verifyingWithChecks([PR]);
    state.decisions.push(
      decision({
        id: "D900",
        node: "P1-N002",
        question: "Keep this bit?",
        default: "yes",
        parked: true,
      }),
    );
    const repo = repoWith(state);
    const pullRequests = new FakePullRequests();
    pullRequests.set(PR, { open: false, merged: true });
    const app = appOver(repo, pullRequests);
    const opened = await call(app, "task_open", {
      nodeId: "P1-N003",
      step: "verify",
    });
    const closed = await call(app, "task_close", {
      taskId: opened.structuredContent!.taskId as string,
      status: "closed",
      summary: "Meets its outcome.",
      report: "Checked every criterion by hand: it meets its outcome.",
    });
    expect(closed.isError).toBeUndefined();
    expect(pullRequests.merges).toEqual([]);
    const s = stateAtHead(repo);
    expect(s.nodes.find((n) => n.id === "P1-N002")!.stage).toBe("verifying");
    const check = s.nodes.find((n) => n.id === "P1-N003")!;
    expect(check.hold?.reason).toContain(
      "parked decision(s) D900 open on P1-N002",
    );
  });
});

describe("closeDecision in isolation (criterion 9)", () => {
  it("does not finish an owner-approves node even once every parked decision closes", () => {
    const state = planWithRule();
    const node2 = state.nodes.find((n) => n.id === "P1-N002")!;
    node2.stage = "verifying";
    const check = node({
      id: "P1-N900",
      kind: "check",
      title: "Verification of The part to build",
      stage: "specified",
      parent: "P1-N002",
      hold: {
        kind: "gated",
        reason: "held for: the merge rule owner-approves on P1-N002",
      },
    });
    state.nodes.push(check);
    state.decisions.push(
      decision({
        id: "D901",
        node: "P1-N002",
        question: "Keep this?",
        default: "yes",
        parked: true,
      }),
    );
    const result = closeDecision(
      state,
      { decisionId: "D901", chosen: "yes", answeredBy: "test" },
      "2026-10-30",
      "owner-approves",
    );
    expect(result.moved).toEqual([]);
    expect(node2.stage).toBe("verifying");
    const checkAfter = state.nodes.find((n) => n.id === "P1-N900")!;
    expect(checkAfter.hold).not.toBeNull();
  });
});

describe("classifyNode's gated check child (F5, criterion 12)", () => {
  it("classifies a verifying node gated for a parked decision alone, with no merge rule involved", () => {
    const state = plan();
    const parent = state.nodes.find((n) => n.id === "P1-N002")!;
    parent.stage = "verifying";
    state.nodes.push(
      node({
        id: "P1-N900",
        kind: "check",
        title: "Verification of The part to build",
        stage: "specified",
        parent: "P1-N002",
        hold: {
          kind: "gated",
          reason: "held for: parked decision(s) D001 open on P1-N002",
        },
      }),
    );
    const byId = nodesById(state);
    const openTasks = openTaskByNode(state);
    expect(classifyNode(parent, byId, openTasks)).toBe("gated");
  });
});
