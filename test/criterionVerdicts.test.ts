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
 * The reviewer's per-criterion verdict (P5-N127, child B; docs/specs/
 * p5-n092-criterion-status.md, The verdict): a verify close's
 * `verdicts`, keyed to the verified node's `criteria` field (node
 * P5-N126, child A). The status column it feeds is covered by
 * test/viewNodePanel.test.ts and
 * src/view/preview/criterionStatusCheck.ts.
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
        title: "A node offering execute",
        stage: "specified",
        parent: "P1-N001",
        repository: SERVICE_REPO,
      }),
      node({
        id: "P1-N006",
        title: "A verifying node with criteria",
        stage: "verifying",
        parent: "P1-N001",
        repository: SERVICE_REPO,
        criteria: [
          { id: "1", text: "First criterion." },
          { id: "2", text: "Second criterion." },
        ],
      }),
      node({
        id: "P1-N007",
        title: "Verification of the node above",
        kind: "check",
        stage: "specified",
        parent: "P1-N006",
        outcome: "P1-N006 is verified against its outcome.",
      }),
      node({
        id: "P1-N008",
        title: "A verifying node with no criteria",
        stage: "verifying",
        parent: "P1-N001",
        repository: SERVICE_REPO,
      }),
      node({
        id: "P1-N009",
        title: "Verification of the node above",
        kind: "check",
        stage: "specified",
        parent: "P1-N008",
        outcome: "P1-N008 is verified against its outcome.",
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

function appOver(repo: FakeRepository, pullRequests = new FakePullRequests()) {
  const store = new StateStore({ reader: repo, writer: repo, now: () => NOW });
  return createApp({ state: { store, now: () => NOW, pullRequests } });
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

async function openVerify(
  app: ReturnType<typeof createApp>,
  nodeId: string,
): Promise<string> {
  const opened = await call(app, "task_open", {
    nodeId,
    step: "verify",
    taken: "assistant",
  });
  expect(opened.isError).toBeUndefined();
  return opened.structuredContent!.taskId as string;
}

beforeEach(() => viewEnv());
afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

describe("verify close: per-criterion verdicts (P5-N127, child B)", () => {
  it("refuses verdicts on any step but verify, naming the step", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const taskId = await openExecute(app, "P1-N002");
    const refused = await call(app, "task_close", {
      taskId,
      status: "needs-judgment",
      summary: "Cannot continue.",
      verdicts: [{ id: "1", verdict: "met" }],
      asks: [{ question: "What now?", default: "Keep going" }],
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain("execute");
  });

  it("records a verdict for every criterion on a closed close, each met (criteria 1, 3)", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const taskId = await openVerify(app, "P1-N007");
    const closed = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Verified.",
      report: "Checked every criterion by hand; all good.",
      verdicts: [
        { id: "1", verdict: "met" },
        { id: "2", verdict: "met", text: "Checked by hand." },
      ],
    });
    expect(closed.isError).toBeUndefined();
    const t = stateAtHead(repo).tasks.find((x) => x.id === taskId)!;
    expect(t.verdicts).toEqual([
      { id: "1", verdict: "met" },
      { id: "2", verdict: "met", text: "Checked by hand." },
    ]);
    expect(t.verdictsAbsent).toBeUndefined();
  });

  it("refuses an unknown id, naming the id and the node (criterion 2)", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const taskId = await openVerify(app, "P1-N007");
    const refused = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Verified.",
      report: "Checked every criterion by hand.",
      verdicts: [
        { id: "1", verdict: "met" },
        { id: "3", verdict: "met" },
      ],
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain('"3"');
    expect(refused.content[0]!.text).toContain("P1-N006");
    const t = stateAtHead(repo).tasks.find((x) => x.id === taskId)!;
    expect(t.status).toBe("open");
  });

  it("refuses a repeated id, naming it and the node (criterion 2)", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const taskId = await openVerify(app, "P1-N007");
    const refused = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Verified.",
      report: "Checked every criterion by hand.",
      verdicts: [
        { id: "1", verdict: "met" },
        { id: "1", verdict: "met" },
      ],
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain('"1"');
    expect(refused.content[0]!.text).toContain("P1-N006");
  });

  it("refuses verdicts naming an id on a node with no criteria at all (criterion 2)", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const taskId = await openVerify(app, "P1-N009");
    const refused = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Verified.",
      report: "Checked by hand.",
      verdicts: [{ id: "1", verdict: "met" }],
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain('"1"');
    expect(refused.content[0]!.text).toContain("P1-N008");
  });

  it("refuses a closed close omitting a criterion, naming it (criterion 3)", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const taskId = await openVerify(app, "P1-N007");
    const refused = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Verified.",
      report: "Checked every criterion by hand.",
      verdicts: [{ id: "1", verdict: "met" }],
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain("missing");
    expect(refused.content[0]!.text).toContain("2");
  });

  it("refuses a closed close carrying another verdict than met, naming the criteria (criterion 3)", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const taskId = await openVerify(app, "P1-N007");
    const refused = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Verified.",
      report: "Checked every criterion by hand.",
      verdicts: [
        { id: "1", verdict: "met" },
        { id: "2", verdict: "not-met" },
      ],
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain("met on every criterion");
    expect(refused.content[0]!.text).toContain("2");
  });

  it("refuses a blocked close carrying no not-met verdict, naming the node (criterion 3)", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const taskId = await openVerify(app, "P1-N007");
    const refused = await call(app, "task_close", {
      taskId,
      status: "blocked",
      summary: "One or more criteria were not met.",
      report: "Checked every criterion by hand; found a defect.",
      verdicts: [
        { id: "1", verdict: "met" },
        { id: "2", verdict: "met" },
      ],
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain("not-met");
    expect(refused.content[0]!.text).toContain("P1-N006");
  });

  it("accepts a blocked close carrying at least one not-met verdict (criterion 3)", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const taskId = await openVerify(app, "P1-N007");
    const blocked = await call(app, "task_close", {
      taskId,
      status: "blocked",
      summary: "The second criterion was not met.",
      report: "Checked every criterion by hand; found a defect in the second.",
      verdicts: [
        { id: "1", verdict: "met" },
        { id: "2", verdict: "not-met", text: "Fails on an empty input." },
      ],
    });
    expect(blocked.isError).toBeUndefined();
    const t = stateAtHead(repo).tasks.find((x) => x.id === taskId)!;
    expect(t.verdicts).toEqual([
      { id: "1", verdict: "met" },
      { id: "2", verdict: "not-met", text: "Fails on an empty input." },
    ]);
  });

  it("sets verdictsAbsent on a blocked close carrying no verdicts, and is accepted (criterion 4)", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const taskId = await openVerify(app, "P1-N007");
    const blocked = await call(app, "task_close", {
      taskId,
      status: "blocked",
      summary: "Could not finish checking.",
      report: "Could not run the review this round.",
    });
    expect(blocked.isError).toBeUndefined();
    const t = stateAtHead(repo).tasks.find((x) => x.id === taskId)!;
    expect(t.verdicts).toBeUndefined();
    expect(t.verdictsAbsent).toBe(true);
  });

  it("sets verdictsAbsent on a needs-judgment close carrying no verdicts too (criterion 4)", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const taskId = await openVerify(app, "P1-N007");
    const gated = await call(app, "task_close", {
      taskId,
      status: "needs-judgment",
      summary: "Two readings fit; the owner picks.",
      report: "Two readings of the criteria fit; the owner picks which.",
      asks: [{ question: "Which reading?", default: "The stricter one" }],
    });
    expect(gated.isError).toBeUndefined();
    const t = stateAtHead(repo).tasks.find((x) => x.id === taskId)!;
    expect(t.verdicts).toBeUndefined();
    expect(t.verdictsAbsent).toBe(true);
  });

  it("takes a verify close exactly as before on a node with no criteria (criterion 4)", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const taskId = await openVerify(app, "P1-N009");
    const closed = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Verified.",
      report: "Checked every criterion by hand.",
    });
    expect(closed.isError).toBeUndefined();
    const t = stateAtHead(repo).tasks.find((x) => x.id === taskId)!;
    expect(t.verdicts).toBeUndefined();
    expect(t.verdictsAbsent).toBeUndefined();
  });
});
