import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../src/httpApp.js";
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
 * The review round as a file (P6-N052,
 * docs/specs/p6-n009-review-rules-in-the-service.md, Criteria of
 * child A3): a verify close's `report`, required and bounded, written
 * in the close's own commit to `orchestration/reviews/<verified
 * node>/<round>-<task>.md`, never kept on the task itself. The pure
 * round-counting and rendering are test/reviewFile.test.ts's.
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
        title: "A verifying node",
        stage: "verifying",
        parent: "P1-N001",
        repository: SERVICE_REPO,
      }),
      node({
        id: "P1-N003",
        title: "Verification of the node above",
        kind: "check",
        stage: "specified",
        parent: "P1-N002",
        outcome: "P1-N002 is verified against its outcome.",
      }),
      node({
        id: "P1-N004",
        title: "A node with no verification pending",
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
    state: { store, now: () => NOW, pullRequests: new FakePullRequests() },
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

function fileAtHead(repo: FakeRepository, path: string): string | undefined {
  return repo.files.get(repo.heads.get("main")!)?.get(path);
}

async function openVerify(
  app: ReturnType<typeof createApp>,
  nodeId: string,
  session = "session-a",
): Promise<string> {
  const opened = await call(app, "task_open", {
    nodeId,
    step: "verify",
    session,
    model: "claude-sonnet-5",
    taken: "assistant",
  });
  expect(opened.isError).toBeUndefined();
  return opened.structuredContent!.taskId as string;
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

describe("verify close: the review round as a file (criteria 1-5)", () => {
  it("refuses a closed verify close with no report, naming the verified node (criteria 1, 2)", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const taskId = await openVerify(app, "P1-N003");
    const refused = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Verified.",
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain("P1-N002");
    const t = stateAtHead(repo).tasks.find((x) => x.id === taskId)!;
    expect(t.status).toBe("open");
  });

  it("refuses a blocked verify close with no report (criterion 2)", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const taskId = await openVerify(app, "P1-N003");
    const refused = await call(app, "task_close", {
      taskId,
      status: "blocked",
      summary: "The criteria do not hold.",
    });
    expect(refused.isError).toBe(true);
  });

  it("refuses a needs-judgment verify close with no report (criterion 2)", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const taskId = await openVerify(app, "P1-N003");
    const refused = await call(app, "task_close", {
      taskId,
      status: "needs-judgment",
      summary: "Two readings fit.",
      asks: [{ question: "Which reading?", default: "The stricter one" }],
    });
    expect(refused.isError).toBe(true);
  });

  it("refuses a report over 60,000 characters, naming the cap (criterion 1)", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const taskId = await openVerify(app, "P1-N003");
    const refused = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Verified.",
      report: "x".repeat(60001),
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain("60000");
  });

  it("refuses report on any step but verify, naming the step", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const taskId = await openExecute(app, "P1-N004");
    const refused = await call(app, "task_close", {
      taskId,
      status: "needs-judgment",
      summary: "Cannot continue.",
      report: "A report on the wrong step.",
      asks: [{ question: "What now?", default: "Keep going" }],
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain("execute");
  });

  it("writes the round to orchestration/reviews/<verified node>/1-<task>.md in the close's own commit, and keeps nothing of it on the task (criteria 1, 3, 5)", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const taskId = await openVerify(app, "P1-N003");
    const before = repo.heads.get("main")!;
    const commitsBefore = repo.commits.length;
    const closed = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Verified against the outcome.",
      report: "Every criterion holds. Checked by hand against the spec.",
    });
    expect(closed.isError).toBeUndefined();
    const after = repo.heads.get("main")!;
    expect(after).not.toBe(before);
    // One commit for the close, not a second one for the report file
    // (criterion 3): the merge watch adds no line here, since this
    // node's execute task carries no pull request.
    expect(repo.commits).toHaveLength(commitsBefore + 1);
    const path = `orchestration/reviews/P1-N002/1-${taskId}.md`;
    const content = fileAtHead(repo, path);
    expect(content).toBeDefined();
    expect(content).toContain("Verified node: P1-N002");
    expect(content).toContain("Check node: P1-N003");
    expect(content).toContain(`Task: ${taskId}`);
    expect(content).toContain("Status: closed");
    expect(content).toContain("Session: session-a");
    expect(content).toContain("Model: claude-sonnet-5");
    expect(content).toContain(
      "Every criterion holds. Checked by hand against the spec.",
    );
    const t = stateAtHead(repo).tasks.find((x) => x.id === taskId)!;
    expect((t as unknown as { report?: unknown }).report).toBeUndefined();
    expect(JSON.stringify(t)).not.toContain("Every criterion holds");
  });

  it("writes report at a blocked close too, never refusing for want of a done node (criterion 2)", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const taskId = await openVerify(app, "P1-N003");
    const closed = await call(app, "task_close", {
      taskId,
      status: "blocked",
      summary: "The criteria do not hold; rework needed.",
      report: "Criterion 3 fails: the file never lands in the commit.",
    });
    expect(closed.isError).toBeUndefined();
    const path = `orchestration/reviews/P1-N002/1-${taskId}.md`;
    expect(fileAtHead(repo, path)).toContain("Status: blocked");
  });

  it("numbers a second round 2 on the same check node, side by side with the first (criterion 4)", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const firstTaskId = await openVerify(app, "P1-N003");
    await call(app, "task_close", {
      taskId: firstTaskId,
      status: "blocked",
      summary: "Rework needed.",
      report: "First round: not yet right.",
    });
    // The rework's own execute close reopens the check node for a
    // second round (closeOut's rework branch); simulated directly on
    // the committed state, which is what the loop itself does.
    const state = stateAtHead(repo);
    const check = state.nodes.find((n) => n.id === "P1-N003")!;
    check.hold = null;
    check.stage = "specified";
    repo.setFile(
      repo.heads.get("main")!,
      "orchestration/state.json",
      stateJson(state),
    );
    // A mend is read by another reviewer (P6-N009, child A2,
    // criterion 1): the second round's session must differ from the
    // first's, or task_open refuses it.
    const secondTaskId = await openVerify(app, "P1-N003", "session-b");
    expect(secondTaskId).not.toBe(firstTaskId);
    const closed = await call(app, "task_close", {
      taskId: secondTaskId,
      status: "closed",
      summary: "Verified on rework.",
      report: "Second round: every criterion holds now.",
    });
    expect(closed.isError).toBeUndefined();
    expect(
      fileAtHead(repo, `orchestration/reviews/P1-N002/1-${firstTaskId}.md`),
    ).toContain("First round");
    expect(
      fileAtHead(repo, `orchestration/reviews/P1-N002/2-${secondTaskId}.md`),
    ).toContain("Second round");
  });
});
