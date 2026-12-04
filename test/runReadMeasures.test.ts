import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../src/httpApp.js";
import { ANSWER_BUDGETS, answerBytes } from "../src/model/answerBudgets.js";
import { mergeWatchOpenLine } from "../src/fire/ledger.js";
import {
  prRevertedLine,
  runAttentionLine,
  viewFocusLine,
} from "../src/model/runLedger.js";
import { journalPathFor, StateStore } from "../src/model/store.js";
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
 * `run_read`'s `measures` field (P6-N011, child A): every figure the
 * service answers through `run_read`, wired together end to end —
 * the pure figure functions are tested on their own in
 * test/runMeasures.test.ts.
 */

const ORIGINAL_ENV = { ...process.env };
const PROJECT = "majodali/project-orchestrator";
const VIEW_SESSION = "the owner, in the view";
const PR1 = "majodali/project-orchestrator-service#1";
const PR2 = "majodali/project-orchestrator-service#2";

function sampleRunState(): State {
  return {
    schema: 0,
    project: PROJECT,
    nodes: [
      node({ id: "P1-N001", title: "The root node", stage: "broken-down" }),
      node({
        id: "P1-N002",
        title: "The run's own node",
        stage: "executing",
        parent: "P1-N001",
      }),
      node({
        id: "P1-N003",
        title: "Verification of The run's own node",
        kind: "check",
        stage: "specified",
        parent: "P1-N002",
        outcome: "P1-N002 is verified against its outcome.",
      }),
    ],
    tasks: [
      task({
        id: "T001",
        node: "P1-N002",
        pr: PR1,
        opened: "2026-10-30T10:00:00Z",
        closed: "2026-10-30T10:30:00Z",
        tokens: { in: 100, out: 200 },
        costSource: "reported",
        role: "implementer",
        model: "claude-sonnet-5",
      }),
      task({
        id: "T002",
        node: "P1-N003",
        step: "verify",
        pr: PR2,
        opened: "2026-10-30T10:45:00Z",
        closed: "2026-10-30T11:00:00Z",
        findings: [
          { kind: "defect", text: "A bug." },
          { kind: "process", text: "A process gap." },
        ],
        role: "reviewer",
        model: "claude-sonnet-5",
      }),
    ],
    decisions: [],
  };
}

function repoWith(state: State): FakeRepository {
  const repo = new FakeRepository();
  repo.heads.set("main", SHA_A);
  repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
  const lines = [
    JSON.stringify({
      ts: "2026-10-30T09:00:00Z",
      event: "run-started",
      node: "P1-N002",
      number: 1,
      budget: { pullRequests: 5, until: null },
    }),
    JSON.stringify({
      ts: "2026-10-30T09:30:00Z",
      event: "state-written",
      task: null,
      node: "P1-N002",
      session: VIEW_SESSION,
      note: "node_update P1-N002: hold lifted.",
      kind: "lift-hold",
    }),
    mergeWatchOpenLine({
      ts: "2026-10-30T10:30:00Z",
      repository: "majodali/project-orchestrator-service",
      sha: "a".repeat(40),
      pr: PR1,
      node: "P1-N002",
      task: "T001",
      session: null,
    }),
    prRevertedLine({ ts: "2026-10-30T11:05:00Z", node: "P1-N002", pr: PR2 }),
    viewFocusLine({
      ts: "2026-10-30T09:45:00Z",
      project: PROJECT,
      seconds: 300,
    }),
    runAttentionLine({
      ts: "2026-10-30T11:10:00Z",
      node: "P1-N002",
      number: 1,
      minutes: 15,
    }),
  ];
  repo.setFile(SHA_A, journalPathFor(NOW), lines.join("\n") + "\n");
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
  const res = await app.request(`/mcp/${PROJECT}`, {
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

beforeEach(() => viewEnv());
afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

describe("run_read: measures (P6-N011, child A outcome)", () => {
  it("answers every figure of the run, each with its source and label", async () => {
    const repo = repoWith(sampleRunState());
    const app = appOver(repo);
    const result = await call(app, "run_read", { node: "P1-N002" });
    expect(result.isError).toBeUndefined();
    const measures = result.structuredContent!.measures as Record<
      string,
      unknown
    >;
    expect(measures).toBeDefined();

    expect(measures.ownerActions).toEqual({
      label: "estimate",
      byKind: { "lift-hold": 1 },
      total: 1,
    });

    expect(measures.focus).toEqual({
      label: "estimate",
      seconds: 300,
      posts: 1,
      capReached: false,
    });

    expect(measures.attentionMinutes).toBe(15);

    expect(measures.pullRequests).toMatchObject({
      opened: { count: 2, source: "the run's tasks" },
      merged: { count: 1 },
      reverted: { count: 1 },
    });

    expect(measures.findingsByKind).toEqual({ defect: 1, process: 1 });
    expect(measures.findingKinds).toEqual([
      "criterion-unmet",
      "defect",
      "test-gap",
      "process",
      "documentation",
      "cost",
    ]);

    const usage = measures.usage as Record<string, unknown>;
    expect(usage.byRole).toMatchObject({
      implementer: { tokens: { in: 100, out: 200 } },
    });

    // RU-019: the measurement is met by the number being recorded,
    // whichever way it falls, not by it necessarily being under
    // budget. One real run's own figures block, with two tasks, two
    // pull requests and two findings, measures well inside the 16 KB
    // bound (P6-N011, criterion 10).
    expect(measures.shortened).toBeUndefined();
    expect(answerBytes(measures)).toBeLessThan(ANSWER_BUDGETS.runFigures.bytes);
  });

  it("answers null and a reason for the attention figures on a run with no such line", async () => {
    const state = sampleRunState();
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_A);
    repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
    repo.setFile(
      SHA_A,
      journalPathFor(NOW),
      JSON.stringify({
        ts: "2026-10-30T09:00:00Z",
        event: "run-started",
        node: "P1-N002",
        number: 1,
        budget: { pullRequests: 5, until: null },
      }) + "\n",
    );
    const app = appOver(repo);
    const result = await call(app, "run_read", { node: "P1-N002" });
    expect(result.isError).toBeUndefined();
    const measures = result.structuredContent!.measures as Record<
      string,
      unknown
    >;
    expect(measures.ownerActions).toEqual({
      value: null,
      reason: "no owner action is recorded for this run",
    });
    expect(measures.focus).toEqual({
      value: null,
      reason: "no view-focus line is recorded for this run",
    });
    expect(measures.attentionMinutes).toBeNull();
  });
});
