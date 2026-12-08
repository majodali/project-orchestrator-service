import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../src/httpApp.js";
import { checkState, childrenOf } from "../src/model/check.js";
import {
  TASK_TIME_LIMIT_HOURS,
  candidates,
  isHigherReview,
  offerOn,
  repositoryForStep,
  scopeOf,
  stepsForStage,
} from "../src/model/loop.js";
import { journalPathFor, StateStore } from "../src/model/store.js";
import { nodeSchema, type State } from "../src/model/schema.js";
import {
  decision,
  node,
  sampleState,
  stateJson,
  task,
} from "./support/states.js";
import {
  FAKE_MCP_TOKEN,
  FakePullRequests,
  FakeRepository,
  NOW,
  SHA_A,
  viewEnv,
} from "./support/view.js";

/**
 * The task loop (the rebuild plan, "The loop and the close-out"):
 * which node `task_next` answers, the claim, and the close-out that
 * moves nodes and raises check nodes, decisions and holds.
 */

const ORIGINAL_ENV = { ...process.env };

function repoWith(state: State): FakeRepository {
  const repo = new FakeRepository();
  repo.heads.set("main", SHA_A);
  repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
  return repo;
}

function appOver(
  repo: FakeRepository,
  now: () => Date = () => NOW,
  pullRequests = new FakePullRequests(),
) {
  const store = new StateStore({ reader: repo, writer: repo, now });
  return createApp({ state: { store, now, pullRequests } });
}

/** The tools a session may call only under a task or on the owner's
 * instruction. A test that gives neither writes as the owner
 * dictated, so that it tests the write and not the authority. */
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

/** A test's bare `task_open` stands for a session claiming directly,
 * with no fired event behind it: it must name the way (P5-N010,
 * criterion 2), and the tests here are not testing which. */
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

/** A small plan: a broken-down root with one done child and two to do,
 * the second waiting for the first. */
function plan(): State {
  return {
    schema: 0,
    project: "majodali/project-orchestrator",
    nodes: [
      node({ id: "P1-N001", title: "The line of work", stage: "broken-down" }),
      node({
        id: "P1-N002",
        title: "The done part",
        stage: "done",
        parent: "P1-N001",
        done: "2026-10-01",
      }),
      node({
        id: "P1-N003",
        title: "The part to build",
        stage: "specified",
        parent: "P1-N001",
        docs: { plan: "docs/plans/first.md", spec: "docs/specs/third.md" },
      }),
      node({
        id: "P1-N004",
        title: "The part to plan",
        stage: "identified",
        parent: "P1-N001",
        after: ["P1-N003"],
        outcome: null,
      }),
    ],
    tasks: [],
    decisions: [
      decision({
        id: "D001",
        node: "P1-N001",
        question: "Which runtime?",
        default: "node",
        chosen: "node",
        decided: "2026-10-01",
      }),
    ],
  };
}

beforeEach(() => viewEnv());
afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

describe("what a node offers", () => {
  it("offers the step its stage admits, and nothing when held, gated, waiting, taken or questioned", () => {
    const state = sampleState();
    const offer = (id: string) =>
      offerOn(
        state.nodes.find((n) => n.id === id)!,
        state,
      );
    expect(offer("P1-N006")).toEqual({
      offered: true,
      steps: ["execute", "break down"],
      role: "implementer",
    });
    expect(offer("P1-N005")).toMatchObject({
      offered: false,
      why: { reason: "dependency", pending: ["P1-N004"] },
    });
    expect(offer("P1-N003")).toMatchObject({ why: { reason: "hold" } });
    expect(offer("P1-N007")).toMatchObject({ why: { reason: "hold" } });
    expect(offer("P1-N008")).toMatchObject({ why: { reason: "approval" } });
    expect(offer("P1-N004")).toMatchObject({
      why: { reason: "open-task", task: "T002" },
    });
    expect(offer("P1-N001")).toMatchObject({ why: { reason: "in-progress" } });
    expect(offer("P1-N002")).toMatchObject({ why: { reason: "done" } });
    expect(offer("P2-N001")).toMatchObject({ why: { reason: "parked" } });
  });

  it("offers no step of a node needing approval while its dependency is also unfinished, naming the dependency as before (P5-N085: the view's classification changed, the offer rule did not)", () => {
    const state = sampleState();
    const node = state.nodes.find((n) => n.id === "P1-N005")!;
    node.start = "approve";
    expect(offerOn(node, state)).toMatchObject({
      offered: false,
      why: { reason: "dependency", pending: ["P1-N004"] },
    });
  });

  it("passes a node by when a decision is open on it, and a child when its parent waits", () => {
    const state = plan();
    state.decisions.push(
      decision({
        id: "D002",
        node: "P1-N003",
        question: "Which?",
        default: "a",
      }),
    );
    expect(
      offerOn(
        state.nodes.find((n) => n.id === "P1-N003")!,
        state,
      ),
    ).toMatchObject({ why: { reason: "open-decision", decisions: ["D002"] } });
    const waiting = plan();
    waiting.nodes.push(
      node({ id: "P2-N001", title: "An earlier line", stage: "specified" }),
    );
    waiting.nodes[0]!.after = ["P2-N001"];
    expect(
      offerOn(
        waiting.nodes.find((n) => n.id === "P1-N003")!,
        waiting,
      ),
    ).toMatchObject({ why: { reason: "dependency", pending: ["P2-N001"] } });
  });

  it("lists the candidates in tree order, filtered by role", () => {
    const all = candidates(sampleState()).map((c) => `${c.node.id} ${c.step}`);
    expect(all).toEqual(["P1-N006 execute"]);
    expect(candidates(sampleState(), "planner")).toEqual([]);
    const state = plan();
    expect(
      candidates(state).map((c) => `${c.node.id} ${c.step} ${c.role}`),
    ).toEqual(["P1-N003 execute implementer"]);
  });

  it("filters candidates by repository, offering a first-in-line step in the asking repository and passing over one in another (the trial, T216, T219; D129)", () => {
    const state = plan();
    // P0-N001 is first in tree order and resolves to the project, the
    // coordinating repository; P1-N003 resolves to a repository of its
    // own and comes later in tree order.
    state.nodes.unshift(
      node({
        id: "P0-N001",
        title: "An earlier line of work",
        stage: "specified",
      }),
    );
    state.nodes.find((n) => n.id === "P1-N003")!.repository =
      "majodali/project-orchestrator-service";
    expect(candidates(state).map((c) => c.node.id)).toEqual([
      "P0-N001",
      "P1-N003",
    ]);
    // Asked for its own repository, P1-N003 is offered though it is
    // not first in tree order: it is not passed over (T216).
    expect(
      candidates(state, undefined, "majodali/project-orchestrator-service").map(
        (c) => c.node.id,
      ),
    ).toEqual(["P1-N003"]);
    // Asked for the coordinating repository, only the first-in-line
    // step there is offered: P1-N003's repository is not claimed for
    // it (T219).
    expect(
      candidates(state, undefined, "majodali/project-orchestrator").map(
        (c) => c.node.id,
      ),
    ).toEqual(["P0-N001"]);
  });
});

describe("the step's repository and the break down offer (P2-N111)", () => {
  it("validates a node without nextStep, defaulting it to execute, and validates one carrying it", () => {
    const bare = node({
      id: "P1-N009",
      title: "No nextStep here",
      stage: "specified",
    });
    const parsedBare = nodeSchema.parse(bare);
    expect(parsedBare.nextStep).toBe("execute");
    const withIt = { ...bare, nextStep: "break down" as const };
    const parsedWithIt = nodeSchema.parse(withIt);
    expect(parsedWithIt.nextStep).toBe("break down");
  });

  it("materialises nextStep on every node at the first write, as start and repository already are (F9)", async () => {
    const state = plan();
    const raw = stateJson(state);
    expect(
      (JSON.parse(raw) as { nodes: Array<Record<string, unknown>> }).nodes.some(
        (n) => Object.hasOwn(n, "nextStep"),
      ),
    ).toBe(false);
    const repo = repoWith(state);
    const app = appOver(repo);
    await call(app, "task_open", { nodeId: "P1-N003", step: "execute" });
    const written = stateAtHead(repo);
    expect(written.nodes.every((n) => n.nextStep === "execute")).toBe(true);
  });

  it("offers only break down, to a planner, when nextStep says so; execute and break down, taking execute first, when it is absent or execute", () => {
    const state = plan();
    const n003 = state.nodes.find((n) => n.id === "P1-N003")!;
    expect(stepsForStage(n003, childrenOf(state))).toEqual([
      "execute",
      "break down",
    ]);
    n003.nextStep = "execute";
    expect(stepsForStage(n003, childrenOf(state))).toEqual([
      "execute",
      "break down",
    ]);
    n003.nextStep = "break down";
    expect(stepsForStage(n003, childrenOf(state))).toEqual(["break down"]);
    expect(offerOn(n003, state)).toEqual({
      offered: true,
      steps: ["break down"],
      role: "planner",
    });
  });

  it("resolves plan, specify and break down to the coordinating repository, and execute and verify to the node's own", () => {
    const state = plan();
    state.project = "majodali/project-orchestrator";
    const n003 = state.nodes.find((n) => n.id === "P1-N003")!;
    n003.repository = "majodali/project-orchestrator-service";
    for (const step of ["plan", "specify", "break down"] as const) {
      expect(repositoryForStep(n003, step, state)).toBe(
        "majodali/project-orchestrator",
      );
    }
    for (const step of ["execute", "verify"] as const) {
      expect(repositoryForStep(n003, step, state)).toBe(
        "majodali/project-orchestrator-service",
      );
    }
  });

  it("offers a planner, under the coordinating repository, the break down of a node whose work is in another repository", () => {
    const state = plan();
    state.project = "majodali/project-orchestrator";
    const n003 = state.nodes.find((n) => n.id === "P1-N003")!;
    n003.repository = "majodali/project-orchestrator-service";
    n003.nextStep = "break down";
    expect(
      candidates(state, "planner", "majodali/project-orchestrator").map(
        (c) => `${c.node.id} ${c.step} ${c.role}`,
      ),
    ).toEqual(["P1-N003 break down planner"]);
    expect(candidates(state, "implementer")).toEqual([]);
    expect(
      candidates(state, undefined, "majodali/project-orchestrator-service"),
    ).toEqual([]);
  });

  it("refuses an execute claim on a node whose nextStep is break down, and claims a planning step's repository by the step, not the node's own", async () => {
    const state = plan();
    state.project = "majodali/project-orchestrator";
    const n003 = state.nodes.find((n) => n.id === "P1-N003")!;
    n003.repository = "majodali/project-orchestrator-service";
    n003.nextStep = "break down";
    const repo = repoWith(state);
    const app = appOver(repo);
    const refused = await call(app, "task_open", {
      nodeId: "P1-N003",
      step: "execute",
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain(
      "offers break down, not execute",
    );

    const wrongRepo = await call(app, "task_open", {
      nodeId: "P1-N003",
      step: "break down",
      repository: "majodali/project-orchestrator-service",
    });
    expect(wrongRepo.isError).toBe(true);
    expect(wrongRepo.content[0]!.text).toContain(
      "P1-N003 belongs to majodali/project-orchestrator, not majodali/project-orchestrator-service",
    );

    const claimed = await call(app, "task_open", {
      nodeId: "P1-N003",
      step: "break down",
      repository: "majodali/project-orchestrator",
    });
    expect(claimed.isError).toBeUndefined();
  });

  it("refuses a specify step closing closed without next, naming the field and its two values, and nothing is committed", async () => {
    const state = plan();
    state.nodes.find((n) => n.id === "P1-N003")!.stage = "planned";
    const repo = repoWith(state);
    const app = appOver(repo);
    await call(app, "task_open", { nodeId: "P1-N003", step: "specify" });
    const before = stateAtHead(repo);
    const refused = await call(app, "task_close", {
      taskId: "T001",
      status: "closed",
      summary: "Specified, but forgot to say what it offers next.",
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain("next");
    expect(refused.content[0]!.text).toContain("execute");
    expect(refused.content[0]!.text).toContain("break down");
    expect(stateAtHead(repo)).toEqual(before);

    const stillNoQuestions = await call(app, "task_close", {
      taskId: "T001",
      status: "closed",
      summary: "Specified, no questions yet.",
      next: "break down",
    });
    expect(stillNoQuestions.isError).toBe(true);
    expect(stillNoQuestions.content[0]!.text).toContain("questions");
    expect(stateAtHead(repo)).toEqual(before);

    const closed = await call(app, "task_close", {
      taskId: "T001",
      status: "closed",
      summary: "Specified.",
      next: "break down",
      questions: ["Does this still serve the goal it was cut for?"],
    });
    expect(closed.isError).toBeUndefined();
    expect(
      stateAtHead(repo).nodes.find((n) => n.id === "P1-N003"),
    ).toMatchObject({ stage: "specified", nextStep: "break down" });
  });

  it("lets a plan step's close omit next, defaulting it to execute, and node_update correct nextStep under an open task", async () => {
    const state = plan();
    state.nodes.find((n) => n.id === "P1-N003")!.stage = "identified";
    const repo = repoWith(state);
    const app = appOver(repo);
    await call(app, "task_open", { nodeId: "P1-N003", step: "plan" });
    const planned = await call(app, "task_close", {
      taskId: "T001",
      status: "closed",
      summary: "Planned, no next yet.",
      outcome: "The part is planned.",
    });
    expect(planned.isError).toBeUndefined();
    expect(
      stateAtHead(repo).nodes.find((n) => n.id === "P1-N003"),
    ).toMatchObject({ nextStep: "execute" });

    await call(app, "task_open", { nodeId: "P1-N003", step: "specify" });
    const corrected = await call(app, "node_update", {
      nodeId: "P1-N003",
      reason: "Its specification names children; break it down instead.",
      nextStep: "break down",
      task: "T002",
    });
    expect(corrected.isError).toBeUndefined();
    expect(
      stateAtHead(repo).nodes.find((n) => n.id === "P1-N003"),
    ).toMatchObject({ nextStep: "break down" });
  });
});

describe("task_next", () => {
  it("answers the first candidate with its brief, and the next candidates", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const next = await call(app, "task_next", { role: "implementer" });
    expect(next.isError).toBeUndefined();
    const content = next.structuredContent!;
    expect(content.sha).toBe(SHA_A);
    const brief = content.next as {
      node: { id: string; class: string };
      step: string;
      role: string;
      ancestors: Array<{ id: string }>;
      documents: { plan: string; spec: string };
      decisions: Array<{ id: string }>;
      tasks: unknown[];
    };
    expect(brief.node.id).toBe("P1-N003");
    expect(brief.node.class).toBe("actionable");
    expect(brief.step).toBe("execute");
    expect(brief.role).toBe("implementer");
    expect(brief.ancestors.map((a) => a.id)).toEqual(["P1-N001"]);
    expect(brief.documents.spec).toBe(
      `https://github.com/majodali/project-orchestrator/blob/${SHA_A}/docs/specs/third.md`,
    );
    expect(brief.decisions.map((d) => d.id)).toEqual(["D001"]);
    expect(content.candidates).toEqual([
      {
        id: "P1-N003",
        title: "The part to build",
        step: "execute",
        role: "implementer",
        rework: false,
      },
    ]);
    expect(repo.commits).toHaveLength(0);

    const none = await call(app, "task_next", { role: "reviewer" });
    expect(none.structuredContent!.next).toBeNull();
    expect(none.structuredContent!.message).toContain("for reviewer");
  });

  it("closes a task open past the time limit as stale first, in one commit", async () => {
    const state = plan();
    const opened = new Date(
      NOW.getTime() - (TASK_TIME_LIMIT_HOURS + 1) * 3600 * 1000,
    )
      .toISOString()
      .replace(/\.\d{3}Z$/, "Z");
    state.tasks.push(
      task({
        id: "T001",
        node: "P1-N003",
        status: "open",
        opened,
        closed: null,
        summary: "Build the part.",
      }),
    );
    const repo = repoWith(state);
    const next = await call(appOver(repo), "task_next");
    expect(next.structuredContent!.staleClosed).toEqual(["T001"]);
    expect(repo.commits).toHaveLength(1);
    const t = stateAtHead(repo).tasks[0]!;
    expect(t.status).toBe("stale");
    expect(t.closed).toBe("2026-10-30T12:00:00Z");
    // The summary stays what the task set out to do; the journal says why.
    expect(t.summary).toBe("Build the part.");
    expect(
      repo.files.get(repo.heads.get("main")!)!.get(journalPathFor(NOW)),
    ).toContain("task_next closed T001 as stale");
    // The node is free again, so it is the answer.
    expect(
      (next.structuredContent!.next as { node: { id: string } }).node.id,
    ).toBe("P1-N003");
  });
});

describe("the claim and the close-out", () => {
  it("moves a node from specified to done through execute and verify, with a check node between", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const opened = await call(app, "task_open", {
      nodeId: "P1-N003",
      step: "execute",
      session: "session one",
    });
    expect(opened.isError).toBeUndefined();
    expect(opened.structuredContent!.taskId).toBe("T001");
    expect(opened.structuredContent!.moved).toEqual(["P1-N003 executing"]);
    let s = stateAtHead(repo);
    expect(s.nodes.find((n) => n.id === "P1-N003")!.stage).toBe("executing");
    expect(s.tasks[0]).toMatchObject({
      id: "T001",
      base: SHA_A,
      role: "implementer",
      status: "open",
      session: "session one",
    });

    // The node offers nothing while the task is open.
    const busy = await call(app, "task_next", { role: "implementer" });
    expect(busy.structuredContent!.next).toBeNull();

    const closed = await call(app, "task_close", {
      taskId: "T001",
      status: "closed",
      summary: "Built the part.",
      pr: "majodali/project-orchestrator#40",
    });
    expect(closed.isError).toBeUndefined();
    expect(closed.structuredContent!.nodeStage).toBe("verifying");
    expect(closed.structuredContent!.moved).toEqual([
      "P1-N003 verifying, check node P1-N005",
    ]);
    expect(closed.structuredContent!.stop).toBeNull();
    s = stateAtHead(repo);
    const check = s.nodes.find((n) => n.id === "P1-N005")!;
    expect(check).toMatchObject({
      kind: "check",
      parent: "P1-N003",
      stage: "specified",
      title: "Verification of The part to build",
      docs: { plan: "docs/plans/first.md", spec: "docs/specs/third.md" },
    });
    expect(checkState(s).findings).toEqual([]);

    // The reviewer's turn is the check node.
    const review = await call(app, "task_next", { role: "reviewer" });
    const brief = review.structuredContent!.next as {
      node: { id: string };
      step: string;
      ancestors: Array<{ id: string }>;
    };
    expect(brief.node.id).toBe("P1-N005");
    expect(brief.step).toBe("verify");
    expect(brief.ancestors.map((a) => a.id)).toEqual(["P1-N001", "P1-N003"]);
    const implementer = await call(app, "task_next", { role: "implementer" });
    expect(implementer.structuredContent!.next).toBeNull();

    const verifying = await call(app, "task_open", {
      nodeId: "P1-N005",
      step: "verify",
      session: "session two",
    });
    expect(verifying.structuredContent!.taskId).toBe("T002");
    const verified = await call(app, "task_close", {
      taskId: "T002",
      status: "closed",
      summary: "Meets its outcome.",
    });
    expect(verified.structuredContent!.moved).toEqual([
      "P1-N005 done",
      "P1-N003 done 2026-10-30",
    ]);
    s = stateAtHead(repo);
    expect(s.nodes.find((n) => n.id === "P1-N003")).toMatchObject({
      stage: "done",
      done: "2026-10-30",
    });
    expect(s.nodes.find((n) => n.id === "P1-N005")!.stage).toBe("done");
    // P1-N004 waited for P1-N003 and is now the planner's.
    const planner = await call(app, "task_next", { role: "planner" });
    expect(
      planner.structuredContent!.next as { node: { id: string }; step: string },
    ).toMatchObject({ node: { id: "P1-N004" }, step: "plan" });
    // The verify close's merge of P1-N003's pull request opens one more
    // commit beside it: the merge watch's own journal line (P2-N080).
    expect(repo.commits).toHaveLength(5);
    const journal = repo.files
      .get(repo.heads.get("main")!)!
      .get(journalPathFor(NOW))!
      .trim()
      .split("\n")
      .map(
        (l) => JSON.parse(l) as { task: string; session: string; note: string },
      );
    expect(journal.map((e) => `${e.task} ${e.session}`)).toEqual([
      "T001 session one",
      "T001 null",
      "T002 session two",
      "T002 null",
      "T002 null",
    ]);
  });

  it("completes a broken-down parent when its last work child is done: the parent enters verifying", async () => {
    const state = plan();
    // Leave one child to do.
    state.nodes = state.nodes.filter((n) => n.id !== "P1-N004");
    const repo = repoWith(state);
    const app = appOver(repo);
    await call(app, "task_open", { nodeId: "P1-N003", step: "execute" });
    await call(app, "task_close", {
      taskId: "T001",
      status: "closed",
      summary: "Built.",
    });
    await call(app, "task_open", { nodeId: "P1-N004", step: "verify" });
    const done = await call(app, "task_close", {
      taskId: "T002",
      status: "closed",
      summary: "Verified.",
    });
    expect(done.structuredContent!.moved).toEqual([
      "P1-N004 done",
      "P1-N003 done 2026-10-30",
      "P1-N001 verifying, check node P1-N005",
    ]);
    const s = stateAtHead(repo);
    expect(s.nodes.find((n) => n.id === "P1-N001")!.stage).toBe("verifying");
    expect(s.nodes.find((n) => n.id === "P1-N005")).toMatchObject({
      kind: "check",
      parent: "P1-N001",
    });
    expect(checkState(s).findings).toEqual([]);
  });

  it("hands a failed verification back for rework, and the rework starts a new round", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    await call(app, "task_open", { nodeId: "P1-N003", step: "execute" });
    await call(app, "task_close", {
      taskId: "T001",
      status: "closed",
      summary: "Built.",
    });
    await call(app, "task_open", { nodeId: "P1-N005", step: "verify" });
    const failed = await call(app, "task_close", {
      taskId: "T002",
      status: "blocked",
      summary: "The outcome is not met: no tests.",
    });
    // A failed verification is not a stop for the owner: the loop
    // hands the node back by itself.
    expect(failed.structuredContent!.moved).toEqual([
      "P1-N005 failed",
      "P1-N003 offers execute again, for the rework",
    ]);
    expect(failed.structuredContent!.stop).toBeNull();
    let s = stateAtHead(repo);
    expect(s.nodes.find((n) => n.id === "P1-N005")!.hold).toEqual({
      kind: "blocked",
      reason: "T002: The outcome is not met: no tests.",
    });
    // The parent stays verifying and offers the rework.
    const next = await call(app, "task_next", { role: "implementer" });
    expect(next.structuredContent!.next).toMatchObject({
      node: { id: "P1-N003", stage: "verifying", class: "actionable" },
      step: "execute",
      // The rework is told what failed, without looking for it.
      rework: {
        checkNode: "P1-N005",
        failed: "T002: The outcome is not met: no tests.",
      },
    });
    expect(
      (next.structuredContent!.candidates as Array<{ rework: boolean }>)[0]!
        .rework,
    ).toBe(true);
    await call(app, "task_open", { nodeId: "P1-N003", step: "execute" });
    const reworked = await call(app, "task_close", {
      taskId: "T003",
      status: "closed",
      summary: "Tests added.",
    });
    expect(reworked.structuredContent!.moved).toEqual([
      "P1-N005 specified again",
    ]);
    s = stateAtHead(repo);
    expect(s.nodes.find((n) => n.id === "P1-N005")).toMatchObject({
      stage: "specified",
      hold: null,
    });
    expect(checkState(s).findings).toEqual([]);
    const review = await call(app, "task_next", { role: "reviewer" });
    expect(
      (review.structuredContent!.next as { node: { id: string } }).node.id,
    ).toBe("P1-N005");
  });

  it("commits a needs-judgment close with asks on the check node itself, though the decision then sits on a hidden node (P4-N050)", async () => {
    // Closing the check node's own verify task with asks (ambiguous
    // criteria, not a failed verification) opens the decision on the
    // check node directly. The node then has no hold and no open
    // task, so it is hidden (src/model/check.ts, isHiddenCheck) — and
    // the write must still commit: renderPlan must not throw building
    // docs/plan.md.
    const repo = repoWith(plan());
    const app = appOver(repo);
    await call(app, "task_open", { nodeId: "P1-N003", step: "execute" });
    await call(app, "task_close", {
      taskId: "T001",
      status: "closed",
      summary: "Built.",
    });
    await call(app, "task_open", { nodeId: "P1-N005", step: "verify" });
    const result = await call(app, "task_close", {
      taskId: "T002",
      status: "needs-judgment",
      summary: "Ambiguous: does the fixture cover the edge case?",
      asks: [
        { question: "Does the fixture cover the edge case?", default: "yes" },
      ],
    });
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent!.moved).toEqual(["P1-N005 waits for D002"]);
    expect(result.structuredContent!.stop).toBe(
      "D002 opened on P1-N005; the owner answers in the view, and the node offers its step again once they are answered",
    );
    const s = stateAtHead(repo);
    const check = s.nodes.find((n) => n.id === "P1-N005")!;
    expect(check.hold).toBeNull();
    expect(
      s.tasks.filter((t) => t.node === "P1-N005" && t.status === "open"),
    ).toHaveLength(0);
    expect(checkState(s).findings).toEqual([]);
    const planDoc = repo.files
      .get(repo.heads.get("main")!)!
      .get("docs/plan.md")!;
    expect(planDoc).toContain(
      "- D002 on Verification of The part to build (P1-N005): Does the fixture cover the edge case? Default: yes",
    );
  });

  it("moves plan, specify and break down steps, and refuses a step the node does not offer", async () => {
    const state = plan();
    state.nodes.find((n) => n.id === "P1-N004")!.after = [];
    const repo = repoWith(state);
    const app = appOver(repo);
    const wrong = await call(app, "task_open", {
      nodeId: "P1-N004",
      step: "execute",
    });
    expect(wrong.isError).toBe(true);
    expect(wrong.content[0]!.text).toContain("offers plan, not execute");
    await call(app, "task_open", { nodeId: "P1-N004", step: "plan" });
    // A planned node needs an outcome: the plan step delivers it at close.
    const refused = await call(app, "task_close", {
      taskId: "T001",
      status: "closed",
      summary: "Planned.",
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain("no outcome sentence");
    const planned = await call(app, "task_close", {
      taskId: "T001",
      status: "closed",
      summary: "Planned.",
      outcome: "The part is planned.",
      docs: { plan: "docs/plans/fourth.md" },
    });
    expect(planned.isError).toBeUndefined();
    expect(
      stateAtHead(repo).nodes.find((n) => n.id === "P1-N004"),
    ).toMatchObject({
      stage: "planned",
      outcome: "The part is planned.",
      docs: { plan: "docs/plans/fourth.md", spec: null },
    });
    await call(app, "task_open", { nodeId: "P1-N004", step: "specify" });
    await call(app, "task_close", {
      taskId: "T002",
      status: "closed",
      summary: "Specified.",
      docs: { spec: "docs/specs/fourth.md" },
      next: "break down",
      questions: ["Does this still serve the goal it was cut for?"],
    });
    expect(
      stateAtHead(repo).nodes.find((n) => n.id === "P1-N004"),
    ).toMatchObject({
      stage: "specified",
      docs: { plan: "docs/plans/fourth.md", spec: "docs/specs/fourth.md" },
      questions: ["Does this still serve the goal it was cut for?"],
    });
    await call(app, "task_open", { nodeId: "P1-N004", step: "break down" });
    const added = await call(app, "node_add", {
      parentId: "P1-N004",
      title: "The first piece",
      outcome: "The first piece exists.",
      stage: "specified",
    });
    expect(added.structuredContent!.nodeId).toBe("P1-N005");
    await call(app, "task_close", {
      taskId: "T003",
      status: "closed",
      summary: "Broken down.",
    });
    const s = stateAtHead(repo);
    expect(s.nodes.find((n) => n.id === "P1-N004")!.stage).toBe("broken-down");
    expect(s.nodes.find((n) => n.id === "P1-N005")).toMatchObject({
      kind: "work",
      parent: "P1-N004",
      stage: "specified",
    });
    expect(checkState(s).findings).toEqual([]);
  });

  it("refuses a claim that another session's claim beat, with nothing committed twice", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    // Another session's claim lands between this call's read and its commit.
    let raced = false;
    repo.afterResolve = () => {
      if (raced) return;
      raced = true;
      const other = plan();
      other.tasks.push(
        task({
          id: "T001",
          node: "P1-N003",
          status: "open",
          closed: null,
          summary: null,
        }),
      );
      const sha = "f".repeat(40);
      repo.setFile(sha, "orchestration/state.json", stateJson(other));
      repo.heads.set("main", sha);
    };
    const claim = await call(app, "task_open", {
      nodeId: "P1-N003",
      step: "execute",
    });
    expect(claim.isError).toBe(true);
    expect(claim.content[0]!.text).toContain("task T001 is open on it");
    expect(repo.commits).toHaveLength(0);
  });

  it("refuses a claim naming a repository the node does not resolve to, saying which it belongs to", async () => {
    const state = plan();
    state.nodes.find((n) => n.id === "P1-N003")!.repository =
      "majodali/project-orchestrator-service";
    const repo = repoWith(state);
    const app = appOver(repo);
    const wrong = await call(app, "task_open", {
      nodeId: "P1-N003",
      step: "execute",
      repository: "majodali/project-orchestrator",
    });
    expect(wrong.isError).toBe(true);
    expect(wrong.content[0]!.text).toContain(
      "P1-N003 belongs to majodali/project-orchestrator-service, not majodali/project-orchestrator",
    );
    expect(repo.commits).toHaveLength(0);
    const right = await call(app, "task_open", {
      nodeId: "P1-N003",
      step: "execute",
      repository: "majodali/project-orchestrator-service",
    });
    expect(right.isError).toBeUndefined();
  });

  it("defaults a branch's repository to the node's own, and to the project only when it is null (F4)", async () => {
    const prs = new FakePullRequests();
    const ownRepoState = plan();
    ownRepoState.nodes.find((n) => n.id === "P1-N003")!.repository =
      "majodali/project-orchestrator-service";
    const ownRepo = repoWith(ownRepoState);
    const ownApp = appOver(ownRepo, () => NOW, prs);
    await call(ownApp, "task_open", { nodeId: "P1-N003", step: "execute" });
    await call(ownApp, "task_close", {
      taskId: "T001",
      status: "closed",
      summary: "Built the part.",
      branch: "build-the-part",
    });
    expect(prs.created).toContainEqual(
      expect.objectContaining({
        repo: "majodali/project-orchestrator-service",
        branch: "build-the-part",
      }),
    );

    const defaultState = plan();
    const defaultRepo = repoWith(defaultState);
    const defaultApp = appOver(defaultRepo, () => NOW, prs);
    await call(defaultApp, "task_open", { nodeId: "P1-N003", step: "execute" });
    await call(defaultApp, "task_close", {
      taskId: "T001",
      status: "closed",
      summary: "Built the other part.",
      branch: "build-the-other-part",
    });
    expect(prs.created).toContainEqual(
      expect.objectContaining({
        repo: "majodali/project-orchestrator",
        branch: "build-the-other-part",
      }),
    );
  });

  it("opens the asks as decisions on the node and tells the session to stop", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    await call(app, "task_open", { nodeId: "P1-N003", step: "execute" });
    const closed = await call(app, "task_close", {
      taskId: "T001",
      status: "closed",
      summary: "Built, with one question.",
      asks: [
        {
          question: "Keep the old route?",
          options: ["yes", "no"],
          default: "no",
        },
      ],
    });
    expect(closed.structuredContent!.decisionsOpened).toEqual(["D002"]);
    expect(closed.structuredContent!.stop).toContain("D002 opened on P1-N003");
    const s = stateAtHead(repo);
    expect(s.decisions.find((d) => d.id === "D002")).toMatchObject({
      node: "P1-N003",
      question: "Keep the old route?",
      options: ["yes", "no"],
      default: "no",
      chosen: null,
    });
    // The check node was still raised; the node itself waits on the owner
    // for anything further, and the check node is not: review proceeds.
    expect(s.nodes.find((n) => n.id === "P1-N003")!.stage).toBe("verifying");
    const next = await call(app, "task_next", { role: "reviewer" });
    expect(
      (next.structuredContent!.next as { node: { id: string } }).node.id,
    ).toBe("P1-N005");
  });

  it("holds the node for the owner on blocked and needs-judgment", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    await call(app, "task_open", { nodeId: "P1-N003", step: "execute" });
    const blocked = await call(app, "task_close", {
      taskId: "T001",
      status: "needs-judgment",
      summary: "Two designs fit; the owner picks.",
    });
    expect(blocked.structuredContent!.stop).toContain("judgment");
    const n = stateAtHead(repo).nodes.find((x) => x.id === "P1-N003")!;
    expect(n.stage).toBe("executing");
    expect(n.hold).toEqual({
      kind: "gated",
      reason: "T001: Two designs fit; the owner picks.",
    });
    const next = await call(app, "task_next");
    expect(next.structuredContent!.next).toBeNull();
  });

  it("closes a task whose node's scope changed as needs-judgment, whatever status was given", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    await call(app, "task_open", { nodeId: "P1-N003", step: "execute" });
    await call(app, "node_update", {
      nodeId: "P1-N003",
      reason: "the owner narrowed it",
      outcome: "A smaller part exists.",
    });
    const closed = await call(app, "task_close", {
      taskId: "T001",
      status: "closed",
      summary: "Built the part as first described.",
    });
    expect(closed.structuredContent!.status).toBe("needs-judgment");
    expect(closed.structuredContent!.stop).toContain("scope changed");
    const s = stateAtHead(repo);
    expect(s.tasks[0]!.summary).toContain("Scope changed during T001");
    expect(s.nodes.find((n) => n.id === "P1-N003")).toMatchObject({
      stage: "executing",
      hold: { kind: "gated" },
    });
    expect(s.nodes.some((n) => n.kind === "check")).toBe(false);
  });

  it("closes a task whose node's repository changed as needs-judgment too (its own scope)", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    await call(app, "task_open", { nodeId: "P1-N003", step: "execute" });
    await call(app, "node_update", {
      nodeId: "P1-N003",
      reason: "its work moved",
      repository: "majodali/project-orchestrator-service",
    });
    const closed = await call(app, "task_close", {
      taskId: "T001",
      status: "closed",
      summary: "Built the part as first described.",
    });
    expect(closed.structuredContent!.status).toBe("needs-judgment");
    expect(closed.structuredContent!.stop).toContain("scope changed");
    const s = stateAtHead(repo);
    expect(s.tasks[0]!.summary).toContain("Scope changed during T001");
  });

  it("keeps a task from before the loop closable: no base, no scope check", async () => {
    const state = plan();
    state.tasks.push(
      task({
        id: "T001",
        node: "P1-N003",
        status: "open",
        closed: null,
        summary: null,
      }),
    );
    const repo = repoWith(state);
    const closed = await call(appOver(repo), "task_close", {
      taskId: "T001",
      status: "closed",
      summary: "Done the old way.",
    });
    expect(closed.structuredContent!.status).toBe("closed");
    expect(closed.structuredContent!.nodeStage).toBe("verifying");
  });

  it("scopes a node by its title, outcome, parent, dependencies and documents only", () => {
    const a = node({ id: "P1-N001", title: "A node", stage: "specified" });
    const b = {
      ...a,
      stage: "executing" as const,
      note: "changed",
      hold: null,
    };
    expect(scopeOf(a)).toBe(scopeOf(b));
    expect(scopeOf({ ...a, outcome: "other" })).not.toBe(scopeOf(a));
  });

  it("counts a node's fence as its scope too (P6-N005, child A2, criterion 4)", () => {
    const a = node({ id: "P1-N001", title: "A node", stage: "specified" });
    expect(scopeOf({ ...a, fence: "f1" })).not.toBe(scopeOf(a));
    expect(scopeOf({ ...a, fence: null })).toBe(scopeOf(a));
  });

  it("counts a node's acceptanceCheck as its scope too (P6-N006, child A1, criterion 3)", () => {
    const a = node({ id: "P1-N001", title: "A node", stage: "specified" });
    const ac = { paths: ["src/**"], command: "npm test" };
    expect(scopeOf({ ...a, acceptanceCheck: ac })).not.toBe(scopeOf(a));
    expect(scopeOf({ ...a, acceptanceCheck: null })).toBe(scopeOf(a));
  });
});

describe("the way a task was taken (P5-N010)", () => {
  /** Bare, past `withTaken`'s test default: what these tests are
   * themselves testing. */
  async function openRaw(
    app: ReturnType<typeof createApp>,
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
        params: { name: "task_open", arguments: args },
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

  function firedLine(overrides: Record<string, unknown> = {}): string {
    return JSON.stringify({
      ts: "2026-10-30T11:00:00Z",
      event: "fired",
      node: "P1-N003",
      step: "execute",
      task: "trig_impl",
      session: null,
      ...overrides,
    });
  }

  it.each(["service", "assistant", "delegated"] as const)(
    "records taken %s when the call names it",
    async (taken) => {
      const repo = repoWith(plan());
      const opened = await call(appOver(repo), "task_open", {
        nodeId: "P1-N003",
        step: "execute",
        taken,
      });
      expect(opened.isError).toBeUndefined();
      expect(stateAtHead(repo).tasks[0]!.taken).toBe(taken);
    },
  );

  it("defaults to service when a fired event for this node and step precedes the claim", async () => {
    const repo = repoWith(plan());
    repo.setFile(SHA_A, journalPathFor(NOW), firedLine());
    const opened = await openRaw(appOver(repo), {
      nodeId: "P1-N003",
      step: "execute",
    });
    expect(opened.isError).toBeUndefined();
    expect(stateAtHead(repo).tasks[0]!.taken).toBe("service");
  });

  it("defaults to service from a fired-session event too", async () => {
    const repo = repoWith(plan());
    repo.setFile(
      SHA_A,
      journalPathFor(NOW),
      JSON.stringify({
        ts: "2026-10-30T11:00:00Z",
        event: "fired-session",
        node: "P1-N003",
        step: "execute",
        task: "trig_impl",
        sessionId: "cse_abc",
        sessionUrl: "https://claude.ai/code/session_abc",
      }),
    );
    const opened = await openRaw(appOver(repo), {
      nodeId: "P1-N003",
      step: "execute",
    });
    expect(opened.isError).toBeUndefined();
    expect(stateAtHead(repo).tasks[0]!.taken).toBe("service");
  });

  it("refuses the claim when no way is given and no fired event precedes it", async () => {
    const repo = repoWith(plan());
    const opened = await openRaw(appOver(repo), {
      nodeId: "P1-N003",
      step: "execute",
    });
    expect(opened.isError).toBe(true);
    expect(opened.content[0]!.text).toContain("no fired event precedes");
    expect(stateAtHead(repo).tasks).toHaveLength(0);
  });

  it("does not default from a fired event for another step, or one spent on a task already closed on this node", async () => {
    const state = plan();
    // A task closed on this node before the fire: the fire is stale,
    // since it was fired for a round that already closed.
    state.tasks.push(
      task({
        id: "T001",
        node: "P1-N003",
        step: "execute",
        status: "closed",
        closed: "2026-10-30T11:30:00Z",
      }),
    );
    const repo = repoWith(state);
    repo.setFile(
      SHA_A,
      journalPathFor(NOW),
      [firedLine(), firedLine({ step: "verify" })].join("\n"),
    );
    const opened = await openRaw(appOver(repo), {
      nodeId: "P1-N003",
      step: "execute",
    });
    expect(opened.isError).toBe(true);
    expect(opened.content[0]!.text).toContain("no fired event precedes");
  });
});

describe("node_add", () => {
  it("adds a root in a named line and a child in its parent's, and refuses a root without a line", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const root = await call(app, "node_add", {
      parentId: null,
      line: "P2",
      title: "A new line of work",
      outcome: null,
    });
    expect(root.structuredContent!.nodeId).toBe("P2-N001");
    const child = await call(app, "node_add", {
      parentId: "P1-N001",
      title: "Another part",
      outcome: "Another part exists.",
      after: ["P1-N003"],
      start: "approve",
    });
    expect(child.structuredContent!.nodeId).toBe("P1-N005");
    const s = stateAtHead(repo);
    expect(s.nodes.find((n) => n.id === "P1-N005")).toMatchObject({
      parent: "P1-N001",
      after: ["P1-N003"],
      start: "approve",
      stage: "identified",
    });
    const bad = await call(app, "node_add", {
      parentId: null,
      title: "No line",
      outcome: null,
    });
    expect(bad.isError).toBe(true);
    expect(bad.content[0]!.text).toContain("plan line");
  });

  it("takes a repository of its own in the same write, so task_next answers it for that repository and not for the coordinating one (P2-N086)", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    // P1-N001 resolves to the project, the coordinating repository
    // (plan()'s nodes carry no repository of their own).
    await call(app, "node_add", {
      parentId: "P1-N001",
      title: "Another repository's part",
      outcome: "The part exists.",
      stage: "specified",
      repository: "majodali/project-orchestrator-service",
    });
    expect(
      stateAtHead(repo).nodes.find((n) => n.id === "P1-N005"),
    ).toMatchObject({ repository: "majodali/project-orchestrator-service" });
    expect(
      candidates(
        stateAtHead(repo),
        "implementer",
        "majodali/project-orchestrator-service",
      ).map((c) => c.node.id),
    ).toContain("P1-N005");
    expect(
      candidates(
        stateAtHead(repo),
        "implementer",
        "majodali/project-orchestrator",
      ).map((c) => c.node.id),
    ).not.toContain("P1-N005");
  });

  it("takes a null repository of its own, overriding a parent's, and refuses one not shaped owner/name", async () => {
    const state = plan();
    state.nodes.find((n) => n.id === "P1-N001")!.repository =
      "majodali/project-orchestrator-service";
    const repo = repoWith(state);
    const app = appOver(repo);
    const child = await call(app, "node_add", {
      parentId: "P1-N001",
      title: "Back to the coordinating repository",
      outcome: "The part exists.",
      repository: null,
    });
    expect(
      stateAtHead(repo).nodes.find(
        (n) => n.id === child.structuredContent!.nodeId,
      ),
    ).toMatchObject({ repository: null });
    const bad = await call(app, "node_add", {
      parentId: "P1-N001",
      title: "Badly named repository",
      outcome: "The part exists.",
      repository: "not-a-repo",
    });
    expect(bad.isError).toBe(true);
  });
});

describe("the owner's acceptance", () => {
  it("marks the open check node done when the owner moves the node to done", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    await call(app, "task_open", { nodeId: "P1-N003", step: "execute" });
    await call(app, "task_close", {
      taskId: "T001",
      status: "closed",
      summary: "Built.",
    });
    const accepted = await call(app, "node_update", {
      nodeId: "P1-N003",
      reason: "accepted by the owner",
      stage: "done",
    });
    expect(accepted.structuredContent!.changes).toEqual([
      "stage verifying -> done",
      "P1-N005 done",
      "P1-N003 done 2026-10-30",
    ]);
    const s = stateAtHead(repo);
    expect(s.nodes.find((n) => n.id === "P1-N005")).toMatchObject({
      stage: "done",
      done: "2026-10-30",
    });
    expect(checkState(s).findings).toEqual([]);
  });
});

describe("the verify refusal (P6-N009, child A2)", () => {
  it("refuses task_open of verify when the caller's session closed the check node's previous verify, naming the task, session and when it closed", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    await call(app, "task_open", { nodeId: "P1-N003", step: "execute" });
    await call(app, "task_close", {
      taskId: "T001",
      status: "closed",
      summary: "Built.",
    });
    // First round, reviewer-a: a failed verification, so the rework
    // follows and a second round is offered.
    await call(app, "task_open", {
      nodeId: "P1-N005",
      step: "verify",
      session: "reviewer-a",
    });
    await call(app, "task_close", {
      taskId: "T002",
      status: "blocked",
      summary: "The outcome is not met: no tests.",
    });
    await call(app, "task_open", { nodeId: "P1-N003", step: "execute" });
    await call(app, "task_close", {
      taskId: "T003",
      status: "closed",
      summary: "Tests added.",
    });
    // reviewer-a, who closed the previous verify, is refused the mend.
    const refused = await call(app, "task_open", {
      nodeId: "P1-N005",
      step: "verify",
      session: "reviewer-a",
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain("P1-N005 verify is refused");
    expect(refused.content[0]!.text).toContain("T002");
    expect(refused.content[0]!.text).toContain("reviewer-a");
    expect(refused.content[0]!.text).toContain("2026-10-30");
    expect(stateAtHead(repo).tasks.map((t) => t.id)).toEqual([
      "T001",
      "T002",
      "T003",
    ]);

    // A different reviewer is not refused.
    const claimed = await call(app, "task_open", {
      nodeId: "P1-N005",
      step: "verify",
      session: "reviewer-b",
    });
    expect(claimed.isError).toBeUndefined();
    expect(claimed.structuredContent!.taskId).toBe("T004");
  });

  it("does not fire on the first round, on a previous round closed stale, or on one whose session is null", async () => {
    // First round: no previous verify task exists yet.
    const repo = repoWith(plan());
    const app = appOver(repo);
    await call(app, "task_open", { nodeId: "P1-N003", step: "execute" });
    await call(app, "task_close", {
      taskId: "T001",
      status: "closed",
      summary: "Built.",
    });
    const firstRound = await call(app, "task_open", {
      nodeId: "P1-N005",
      step: "verify",
      session: "reviewer-a",
    });
    expect(firstRound.isError).toBeUndefined();

    // A previous round closed stale: the service closed it, no
    // session did, so the next claim by the same name is not refused.
    const staleRepo = repoWith(plan());
    const staleApp = appOver(staleRepo, () => new Date(NOW.getTime()));
    await call(staleApp, "task_open", { nodeId: "P1-N003", step: "execute" });
    await call(staleApp, "task_close", {
      taskId: "T001",
      status: "closed",
      summary: "Built.",
    });
    await call(staleApp, "task_open", {
      nodeId: "P1-N005",
      step: "verify",
      session: "reviewer-a",
    });
    const staleState = stateAtHead(staleRepo);
    const staleVerify = staleState.tasks.find((t) => t.id === "T002")!;
    staleVerify.status = "stale";
    staleVerify.closed = NOW.toISOString().replace(/\.\d{3}Z$/, "Z");
    staleRepo.setFile(
      staleRepo.heads.get("main")!,
      "orchestration/state.json",
      JSON.stringify(staleState),
    );
    const afterStale = await call(staleApp, "task_open", {
      nodeId: "P1-N005",
      step: "verify",
      session: "reviewer-a",
    });
    expect(afterStale.isError).toBeUndefined();

    // A previous round whose session is null is not refused, whatever
    // session claims next.
    const nullRepo = repoWith(plan());
    const nullApp = appOver(nullRepo);
    await call(nullApp, "task_open", { nodeId: "P1-N003", step: "execute" });
    await call(nullApp, "task_close", {
      taskId: "T001",
      status: "closed",
      summary: "Built.",
    });
    await call(nullApp, "task_open", { nodeId: "P1-N005", step: "verify" });
    await call(nullApp, "task_close", {
      taskId: "T002",
      status: "blocked",
      summary: "Not met.",
    });
    await call(nullApp, "task_open", { nodeId: "P1-N003", step: "execute" });
    await call(nullApp, "task_close", {
      taskId: "T003",
      status: "closed",
      summary: "Fixed.",
    });
    const afterNullSession = await call(nullApp, "task_open", {
      nodeId: "P1-N005",
      step: "verify",
      session: "reviewer-a",
    });
    expect(afterNullSession.isError).toBeUndefined();
  });

  it("is unconditional: no project setting turns it off, even absent any review section", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    // No orchestration/orchestrator.json at all: every setting this
    // service reads falls back to its default, and the refusal still
    // fires — rule 3 reads no setting.
    await call(app, "task_open", { nodeId: "P1-N003", step: "execute" });
    await call(app, "task_close", {
      taskId: "T001",
      status: "closed",
      summary: "Built.",
    });
    await call(app, "task_open", {
      nodeId: "P1-N005",
      step: "verify",
      session: "reviewer-a",
    });
    await call(app, "task_close", {
      taskId: "T002",
      status: "blocked",
      summary: "Not met.",
    });
    await call(app, "task_open", { nodeId: "P1-N003", step: "execute" });
    await call(app, "task_close", {
      taskId: "T003",
      status: "closed",
      summary: "Fixed.",
    });
    const refused = await call(app, "task_open", {
      nodeId: "P1-N005",
      step: "verify",
      session: "reviewer-a",
    });
    expect(refused.isError).toBe(true);
  });
});

describe("the higher review (P6-N009, child A2)", () => {
  it("derives a higher review from a parent with work children, and not from one with none", () => {
    const state = plan();
    state.nodes.find((n) => n.id === "P1-N001")!.stage = "verifying";
    const check = node({
      id: "P1-N005",
      title: "Verification of The line of work",
      stage: "specified",
      parent: "P1-N001",
      kind: "check",
    });
    state.nodes.push(check);
    expect(isHigherReview(check, state)).toBe(true);

    const leaf = node({
      id: "P1-N006",
      title: "A leaf node",
      stage: "verifying",
    });
    const leafCheck = node({
      id: "P1-N007",
      title: "Verification of A leaf node",
      stage: "specified",
      parent: "P1-N006",
      kind: "check",
    });
    const leafState: State = {
      ...state,
      nodes: [...state.nodes, leaf, leafCheck],
    };
    expect(isHigherReview(leafCheck, leafState)).toBe(false);
    // Not a check node at all: never a higher review.
    expect(isHigherReview(leaf, leafState)).toBe(false);
  });

  it("the claim answers the parent's questions, or names its docs.spec where it has none", async () => {
    // P1-N001 only enters verifying, with its own check node, once
    // every work child of it is done (completing the leaf P1-N003's
    // own execute/verify first) — that check node is the higher
    // review, not P1-N003's own.
    const withQuestions = plan();
    withQuestions.nodes = withQuestions.nodes.filter((n) => n.id !== "P1-N004");
    withQuestions.nodes.find((n) => n.id === "P1-N001")!.questions = [
      "Does the cut still serve the goal?",
    ];
    const repo = repoWith(withQuestions);
    const app = appOver(repo);
    await call(app, "task_open", { nodeId: "P1-N003", step: "execute" });
    await call(app, "task_close", {
      taskId: "T001",
      status: "closed",
      summary: "Built.",
    });
    await call(app, "task_open", { nodeId: "P1-N004", step: "verify" });
    const verified = await call(app, "task_close", {
      taskId: "T002",
      status: "closed",
      summary: "Verified.",
    });
    expect(verified.structuredContent!.moved).toEqual([
      "P1-N004 done",
      "P1-N003 done 2026-10-30",
      "P1-N001 verifying, check node P1-N005",
    ]);

    const claim = await call(app, "task_next", { role: "reviewer" });
    const next = claim.structuredContent!.next as {
      node: { id: string };
      higherReview?: { questions: string[] | null; docsSpec?: string | null };
    };
    expect(next.node.id).toBe("P1-N005");
    expect(next.higherReview).toEqual({
      questions: ["Does the cut still serve the goal?"],
    });

    // No questions on the parent: the claim names its docs.spec.
    const withoutQuestions = plan();
    withoutQuestions.nodes = withoutQuestions.nodes.filter(
      (n) => n.id !== "P1-N004",
    );
    withoutQuestions.nodes.find((n) => n.id === "P1-N001")!.docs.spec =
      "docs/specs/line.md";
    const repo2 = repoWith(withoutQuestions);
    const app2 = appOver(repo2);
    await call(app2, "task_open", { nodeId: "P1-N003", step: "execute" });
    await call(app2, "task_close", {
      taskId: "T001",
      status: "closed",
      summary: "Built.",
    });
    await call(app2, "task_open", { nodeId: "P1-N004", step: "verify" });
    await call(app2, "task_close", {
      taskId: "T002",
      status: "closed",
      summary: "Verified.",
    });
    const claim2 = await call(app2, "task_next", { role: "reviewer" });
    const next2 = claim2.structuredContent!.next as {
      node: { id: string };
      higherReview?: { questions: string[] | null; docsSpec?: string | null };
    };
    expect(next2.node.id).toBe("P1-N005");
    expect(next2.higherReview?.questions).toBeNull();
    expect(next2.higherReview?.docsSpec).toMatch(
      /^https:\/\/github\.com\/majodali\/project-orchestrator\/blob\/[0-9a-f]{40}\/docs\/specs\/line\.md$/,
    );
  });

  it("carries no higherReview field for an ordinary verify, the parent's own leaf check node", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    await call(app, "task_open", { nodeId: "P1-N003", step: "execute" });
    await call(app, "task_close", {
      taskId: "T001",
      status: "closed",
      summary: "Built.",
    });
    const next = (await call(app, "task_next", { role: "reviewer" }))
      .structuredContent!.next as Record<string, unknown>;
    expect(next.higherReview).toBeUndefined();
  });
});

describe("the questions field (P6-N009, child A2)", () => {
  it("is set by node_add, corrected by node_update, and refused while an open execute or verify task stands on the node", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const added = await call(app, "node_add", {
      parentId: "P1-N001",
      title: "An interior node",
      outcome: "It is broken down.",
      stage: "specified",
      questions: ["Is this still worth doing?"],
    });
    const id = added.structuredContent!.nodeId as string;
    expect(stateAtHead(repo).nodes.find((n) => n.id === id)).toMatchObject({
      questions: ["Is this still worth doing?"],
    });

    await call(app, "task_open", { nodeId: id, step: "execute" });
    const refused = await call(app, "node_update", {
      nodeId: id,
      reason: "Trying to edit the questions mid-task.",
      questions: ["A different question."],
      task: "T001",
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain("T001");
    expect(refused.content[0]!.text).toContain("questions are not");
    await call(app, "task_close", {
      taskId: "T001",
      status: "closed",
      summary: "Done.",
    });

    const corrected = await call(app, "node_update", {
      nodeId: id,
      reason: "Correcting the questions.",
      questions: ["A sharper question."],
      ownerInstruction: "the owner dictated this change",
    });
    expect(corrected.isError).toBeUndefined();
    expect(stateAtHead(repo).nodes.find((n) => n.id === id)).toMatchObject({
      questions: ["A sharper question."],
    });
  });

  it("a specify close applies questions at closed, as it applies fence, docs and next", async () => {
    const state = plan();
    state.nodes.find((n) => n.id === "P1-N003")!.stage = "planned";
    const repo = repoWith(state);
    const app = appOver(repo);
    await call(app, "task_open", { nodeId: "P1-N003", step: "specify" });
    const closed = await call(app, "task_close", {
      taskId: "T001",
      status: "closed",
      summary: "Specified.",
      next: "break down",
      questions: ["Does this still serve the goal it was cut for?"],
    });
    expect(closed.isError).toBeUndefined();
    expect(
      stateAtHead(repo).nodes.find((n) => n.id === "P1-N003"),
    ).toMatchObject({
      questions: ["Does this still serve the goal it was cut for?"],
    });
  });

  it("refuses the schema's own bounds: an empty list, eleven questions, an over-long string, naming the bound", () => {
    const base = node({
      id: "P1-N009",
      title: "A node",
      stage: "specified",
    });
    expect(() => nodeSchema.parse({ ...base, questions: [] })).toThrow(
      />=1 items/,
    );
    expect(() =>
      nodeSchema.parse({
        ...base,
        questions: Array.from({ length: 11 }, (_, i) => `Question ${i}`),
      }),
    ).toThrow(/<=10 items/);
    expect(() =>
      nodeSchema.parse({ ...base, questions: ["x".repeat(201)] }),
    ).toThrow(/<=200 characters/);
    expect(() => nodeSchema.parse({ ...base, questions: [5] })).toThrow(
      /expected string/,
    );
    expect(nodeSchema.parse({ ...base, questions: undefined }).questions).toBe(
      undefined,
    );
  });

  it("counts as the node's scope: a change to it during another session's open task closes that task needs-judgment", async () => {
    // The open-task refusal above covers execute and verify only
    // (the questions are not the worker's or the reviewer's to edit);
    // a specify task is not blocked, so a change the owner makes
    // while one is open is a changed scope at its close instead.
    const state = plan();
    state.nodes.find((n) => n.id === "P1-N003")!.stage = "planned";
    state.nodes.find((n) => n.id === "P1-N003")!.questions = ["Original?"];
    const repo = repoWith(state);
    const app = appOver(repo);
    await call(app, "task_open", {
      nodeId: "P1-N003",
      step: "specify",
      session: "planner-a",
    });
    const updated = await call(app, "node_update", {
      nodeId: "P1-N003",
      reason: "The owner changed the questions mid-task.",
      questions: ["Changed?"],
      ownerInstruction: "the owner dictated this change",
    });
    expect(updated.isError).toBeUndefined();
    const closed = await call(app, "task_close", {
      taskId: "T001",
      status: "closed",
      summary: "Specified, unaware the questions moved.",
      next: "execute",
    });
    expect(closed.structuredContent!.status).toBe("needs-judgment");
    expect(closed.structuredContent!.stop).toContain("scope changed");
    const s = stateAtHead(repo);
    expect(s.tasks.find((t) => t.id === "T001")).toMatchObject({
      status: "needs-judgment",
    });
    expect(s.tasks.find((t) => t.id === "T001")!.summary).toContain(
      "Scope changed during T001",
    );
  });

  it("refuses a specify close with next break down without questions, naming the node; the same close with next execute is not refused", async () => {
    const state = plan();
    state.nodes.find((n) => n.id === "P1-N003")!.stage = "planned";
    const repo = repoWith(state);
    const app = appOver(repo);
    await call(app, "task_open", { nodeId: "P1-N003", step: "specify" });
    const refused = await call(app, "task_close", {
      taskId: "T001",
      status: "closed",
      summary: "Specified, no questions.",
      next: "break down",
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain("P1-N003");
    expect(refused.content[0]!.text).toContain("questions");

    const closedExecute = await call(app, "task_close", {
      taskId: "T001",
      status: "closed",
      summary: "Specified, offering execute instead.",
      next: "execute",
    });
    expect(closedExecute.isError).toBeUndefined();
  });
});
