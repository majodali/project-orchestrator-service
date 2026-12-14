import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../src/httpApp.js";
import { checkState, childrenOf } from "../src/model/check.js";
import {
  TASK_TIME_LIMIT_HOURS,
  candidates,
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
    lines: { P1: { name: "The founding line", purpose: "Everything here." } },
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

  it("refuses a specify step closing closed without next, naming the field and its two values, commits nothing of the close itself", async () => {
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
    // Nothing of the refused close itself landed: same nodes, tasks
    // and decisions as before it. The one difference is the service's
    // own symptom (P5-N113, criterion 6), its own separate commit,
    // naming the node, the step and the time it saw.
    const after = stateAtHead(repo);
    expect(after.nodes).toEqual(before.nodes);
    expect(after.tasks).toEqual(before.tasks);
    expect(after.decisions).toEqual(before.decisions);
    expect(after.improvements).toMatchObject([
      {
        source: "service",
        place: { node: "P1-N003" },
        text: expect.stringContaining(
          "task_close for T001 on P1-N003 (specify) refused",
        ),
      },
    ]);

    const closed = await call(app, "task_close", {
      taskId: "T001",
      status: "closed",
      summary: "Specified.",
      next: "break down",
      // A `break down` close needs questions, since an interior
      // node's check node has criteria to read nowhere else (P6-N009,
      // child A2, criterion 7).
      questions: ["Does the plan's cut still make sense?"],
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
    // A first execute step, with no earlier execute task recording a
    // pull request, answers `rework: null` (P2-N295, criterion 4).
    expect((content.next as { rework: unknown }).rework).toBeNull();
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
    // One of the service's own symptoms (P5-N113, criterion 6): an
    // entry naming the node, the step and the time it saw, in the
    // same commit as the stale close itself.
    expect(stateAtHead(repo).improvements).toMatchObject([
      {
        source: "service",
        place: { node: "P1-N003" },
        text: expect.stringContaining("T001 on P1-N003 (execute) closed stale"),
      },
    ]);
    // With no settings file, taskLiveness is disabled and the
    // deadline is the 24-hour cap alone (P2-N271, specification §7):
    // the entry still names the deadline it passed.
    const capAt = new Date(
      new Date(opened).getTime() + TASK_TIME_LIMIT_HOURS * 3600 * 1000,
    )
      .toISOString()
      .replace(/\.\d{3}Z$/, "Z");
    expect(stateAtHead(repo).improvements[0]!.text).toBe(
      `T001 on P1-N003 (execute) closed stale at 2026-10-30T12:00:00Z: ` +
        `past its deadline ${capAt}, the 24-hour limit.`,
    );
  });

  it("queues its fire and watch checks, rather than running either in the request, when a checks queue is configured (node P2-N276, specification §3)", async () => {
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
    const sent: Array<{
      sha: string;
      parentSha: string;
      session: string | null;
    }> = [];
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });
    const app = createApp({
      state: {
        store,
        now: () => NOW,
        pullRequests: new FakePullRequests(),
        checksQueue: {
          send: async (body) => {
            sent.push(body);
            return true;
          },
        },
      },
    });

    const next = await call(app, "task_next");

    expect(next.structuredContent!.staleClosed).toEqual(["T001"]);
    // Exactly the stale-close commit itself: no check ran in the
    // request, so no further commit was made.
    expect(repo.commits).toHaveLength(1);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      sha: repo.commits[0]!.sha,
      parentSha: SHA_A,
    });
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
      report: "Checked every criterion by hand: it meets its outcome.",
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
      .map((l) => JSON.parse(l) as Record<string, unknown>);
    // Two `step-offered` lines ride beside their own commit's own
    // `state-written` line (P5-N101, child 4), carrying no task or
    // session: the check node P1-N005 newly offers verify the moment
    // T001 closes it into being, and P1-N004 newly offers plan the
    // moment T002's close marks P1-N003 done.
    expect(journal.map((e) => `${e.task} ${e.session}`)).toEqual([
      "T001 session one",
      "T001 null",
      "undefined undefined",
      "T002 session two",
      "T002 null",
      "undefined undefined",
      "T002 null",
    ]);
    expect(
      journal
        .filter((e) => e.event === "step-offered")
        .map((e) => ({ node: e.node, step: e.step })),
    ).toEqual([
      { node: "P1-N005", step: "verify" },
      { node: "P1-N004", step: "plan" },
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
      report: "Checked every criterion by hand.",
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
      report: "The outcome is not met: no tests cover the new code.",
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

  it("carries the pull request and the head to branch from in the rework answer (P2-N255)", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const opened = await call(app, "task_open", {
      nodeId: "P1-N003",
      step: "execute",
    });
    const builtClose = await call(app, "task_close", {
      taskId: opened.structuredContent!.taskId as string,
      status: "closed",
      summary: "Built.",
      pr: "majodali/project-orchestrator#71",
    });
    expect(builtClose.structuredContent!.pr).toBe(
      "majodali/project-orchestrator#71",
    );
    await call(app, "task_open", { nodeId: "P1-N005", step: "verify" });
    await call(app, "task_close", {
      taskId: "T002",
      status: "blocked",
      summary: "The outcome is not met: no tests.",
      report: "The outcome is not met: no tests cover the new code.",
    });
    // The recorded head of the execute task that closed the pull
    // request — the failed-verification path never reads GitHub for it
    // (the specification, "The rework answer") — is the fake App's
    // default `headSha`.
    const recordedHead = stateAtHead(repo).tasks.find(
      (t) => t.pr === "majodali/project-orchestrator#71",
    )!.ref;
    expect(recordedHead).toBe("e".repeat(40));
    const next = await call(app, "task_next", { role: "implementer" });
    expect(next.structuredContent!.next).toMatchObject({
      node: { id: "P1-N003" },
      step: "execute",
      rework: {
        pullRequests: [
          { ref: "majodali/project-orchestrator#71", head: recordedHead },
        ],
      },
    });
    expect(
      (next.structuredContent!.next as { rework: { note: string } }).rework
        .note,
    ).toMatch(/branch from its head/);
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
      report:
        "Ambiguous: it is not clear whether the fixture covers the edge case.",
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
      questions: ["Does the plan's cut still make sense?"],
    });
    expect(
      stateAtHead(repo).nodes.find((n) => n.id === "P1-N004"),
    ).toMatchObject({
      stage: "specified",
      docs: { plan: "docs/plans/fourth.md", spec: "docs/specs/fourth.md" },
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

  it("counts a node's criteria as its scope too (P5-N126, child A, criterion 2)", () => {
    const a = node({ id: "P1-N001", title: "A node", stage: "specified" });
    const criteria = [{ id: "1", text: "It works." }];
    expect(scopeOf({ ...a, criteria })).not.toBe(scopeOf(a));
    expect(scopeOf({ ...a, criteria: undefined })).toBe(scopeOf(a));
  });

  it("closes a task whose node's criteria changed as needs-judgment too (its own scope)", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    await call(app, "task_open", { nodeId: "P1-N003", step: "execute" });
    await call(app, "node_update", {
      nodeId: "P1-N003",
      reason: "the owner gave it criteria",
      criteria: [{ id: "1", text: "It works." }],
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

  it("counts a node's tools as its scope too (P6-N007, child A1, criterion 3)", () => {
    const a = node({ id: "P1-N001", title: "A node", stage: "specified" });
    const tools = { beforeClose: ["ci.yml"] };
    expect(scopeOf({ ...a, tools })).not.toBe(scopeOf(a));
    expect(scopeOf({ ...a, tools: null })).toBe(scopeOf(a));
  });

  it("excludes a node's complexity and value from its scope, as budget and mergeRule are excluded (P5-N121, criterion 17)", () => {
    const a = node({ id: "P1-N001", title: "A node", stage: "verifying" });
    const complexity = {
      level: 3 as const,
      basis: "estimate" as const,
      at: "2026-12-08T00:00:00Z",
      by: "T001",
    };
    const value = {
      level: 4 as const,
      basis: "estimate" as const,
      at: "2026-12-08T00:00:00Z",
      by: "owner" as const,
    };
    expect(scopeOf({ ...a, complexity })).toBe(scopeOf(a));
    expect(scopeOf({ ...a, value })).toBe(scopeOf(a));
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
    // The HTTP status alongside the tool result (P2-N252, criterion
    // 2): a worded refusal is never carried on a bare 500, the exact
    // fault D581 records task_open answering twice for P2-N250.
    return { ...body.result, status: res.status };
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
    // A worded refusal, at 200 — never the bare HTTP 500 D581 records
    // task_open answering twice for P2-N250 under exactly this
    // condition (P2-N252, criterion 2).
    expect(opened.status).toBe(200);
    expect(opened.isError).toBe(true);
    expect(opened.content[0]!.text).toContain("no fired event precedes");
    expect(stateAtHead(repo).tasks).toHaveLength(0);
  });

  it("refuses a bare claim on a verify step the same way, never a bare HTTP 500 (D581, P2-N252, criterion 2)", async () => {
    // The exact shape of D581's fault: a check node's own `verify`
    // step, no `taken`, no fired precedent — task_open for P2-N250 was
    // answered twice with HTTP 500 under this condition; the call
    // naming `taken: "service"` explicitly committed as T923.
    const state = plan();
    state.nodes.push(
      node({
        id: "P1-N005",
        kind: "check",
        title: "Verification of The line of work",
        outcome: "P1-N001 is verified against its outcome.",
        stage: "specified",
        parent: "P1-N001",
      }),
    );
    const repo = repoWith(state);
    const opened = await openRaw(appOver(repo), {
      nodeId: "P1-N005",
      step: "verify",
    });
    expect(opened.status).toBe(200);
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
