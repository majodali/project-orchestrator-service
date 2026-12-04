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

const PRa = "majodali/project-orchestrator-service#101";
const PRb = "majodali/project-orchestrator-service#102";
const PRc = "majodali/project-orchestrator-service#103";
const PRd = "majodali/project-orchestrator-service#104";
const PRe = "majodali/project-orchestrator-service#105";
const PRf = "majodali/project-orchestrator-service#106";
const PRg = "majodali/project-orchestrator-service#107";
const PRh = "majodali/project-orchestrator-service#108";

/** A fixture sized like a real run, not a two-task one: ten tasks
 * across eight pull requests, two review rounds and one rework, three
 * finding kinds, and four distinct models, one task with none (P6-N011,
 * criterion 10 — RU-019: the number is recorded, whichever way it
 * falls). */
function realisticRunState(): State {
  return {
    schema: 0,
    project: PROJECT,
    nodes: [
      node({ id: "P2-N001", title: "The root node", stage: "broken-down" }),
      node({
        id: "P2-N002",
        title: "The run's own node",
        stage: "executing",
        parent: "P2-N001",
        budget: { pullRequests: 10, until: null },
      }),
      node({
        id: "P2-N003",
        title: "Verification of The run's own node",
        kind: "check",
        stage: "specified",
        parent: "P2-N002",
        outcome: "P2-N002 is verified against its outcome.",
      }),
    ],
    tasks: [
      task({
        id: "T101",
        node: "P2-N002",
        pr: PRa,
        role: "implementer",
        model: "claude-sonnet-5",
        tokens: { in: 1200, out: 3400, cacheRead: 52000, cacheWrite: 1800 },
        costSource: "reported",
        opened: "2026-10-30T09:00:00Z",
        closed: "2026-10-30T09:40:00Z",
      }),
      task({
        id: "T102",
        node: "P2-N002",
        pr: PRb,
        role: "implementer",
        model: "claude-sonnet-5",
        tokens: { in: 900, out: 2100, cacheRead: 31000, cacheWrite: 900 },
        costSource: "reported",
        opened: "2026-10-30T10:00:00Z",
        closed: "2026-10-30T10:35:00Z",
      }),
      task({
        id: "T103",
        node: "P2-N002",
        pr: PRc,
        role: "implementer",
        model: "claude-opus-5",
        tokens: { in: 500, out: 1200 },
        opened: "2026-10-30T11:00:00Z",
        closed: "2026-10-30T11:30:00Z",
      }),
      task({
        id: "T104",
        node: "P2-N003",
        step: "verify",
        pr: PRd,
        role: "reviewer",
        model: "claude-sonnet-5",
        status: "blocked",
        findings: [
          { kind: "defect", text: "A null check is missing on the new field." },
          { kind: "test-gap", text: "No test covers the empty-array case." },
        ],
        opened: "2026-10-30T12:00:00Z",
        closed: "2026-10-30T12:30:00Z",
      }),
      task({
        id: "T105",
        node: "P2-N002",
        pr: PRd,
        role: "implementer",
        model: "claude-sonnet-5",
        tokens: { in: 300, out: 700, cacheRead: 9000, cacheWrite: 200 },
        costSource: "reported",
        opened: "2026-10-30T12:45:00Z",
        closed: "2026-10-30T13:05:00Z",
      }),
      task({
        id: "T106",
        node: "P2-N003",
        step: "verify",
        pr: PRd,
        role: "reviewer",
        model: "claude-sonnet-5",
        status: "closed",
        findings: [
          {
            kind: "process",
            text: "The pull request description did not say what was skipped.",
          },
        ],
        opened: "2026-10-30T13:20:00Z",
        closed: "2026-10-30T13:40:00Z",
      }),
      task({
        id: "T107",
        node: "P2-N002",
        pr: PRe,
        role: "implementer",
        model: "claude-haiku-5",
        tokens: { in: 600, out: 900 },
        costSource: "transcript",
        opened: "2026-10-30T14:00:00Z",
        closed: "2026-10-30T14:20:00Z",
      }),
      task({
        id: "T108",
        node: "P2-N002",
        pr: PRf,
        role: "implementer",
        model: null,
        tokens: { in: 0, out: 0 },
        opened: "2026-10-30T15:00:00Z",
        closed: "2026-10-30T15:10:00Z",
      }),
      task({
        id: "T109",
        node: "P2-N002",
        pr: PRg,
        role: "implementer",
        model: "claude-sonnet-5",
        tokens: { in: 450, out: 1100, cacheRead: 8000, cacheWrite: 300 },
        costSource: "reported",
        opened: "2026-10-30T16:00:00Z",
        closed: "2026-10-30T16:25:00Z",
      }),
      task({
        id: "T110",
        node: "P2-N002",
        pr: PRh,
        role: "implementer",
        model: "claude-opus-5",
        tokens: { in: 350, out: 800, cacheRead: 4000, cacheWrite: 150 },
        costSource: "reported",
        opened: "2026-10-30T17:00:00Z",
        closed: "2026-10-30T17:30:00Z",
      }),
    ],
    decisions: [],
  };
}

function repoWithRealisticRun(): FakeRepository {
  const repo = new FakeRepository();
  repo.heads.set("main", SHA_A);
  repo.setFile(
    SHA_A,
    "orchestration/state.json",
    stateJson(realisticRunState()),
  );
  const lines =
    [
      JSON.stringify({
        ts: "2026-10-30T08:55:00Z",
        event: "run-started",
        node: "P2-N002",
        number: 1,
        budget: { pullRequests: 10, until: null },
      }),
      JSON.stringify({
        ts: "2026-10-30T09:05:00Z",
        event: "state-written",
        task: null,
        node: "P2-N002",
        session: VIEW_SESSION,
        note: "node_update P2-N002: hold lifted.",
        kind: "lift-hold",
      }),
      JSON.stringify({
        ts: "2026-10-30T09:50:00Z",
        event: "state-written",
        task: null,
        node: "P2-N002",
        session: VIEW_SESSION,
        note: "decision_close D900: yes",
        kind: "decision-close",
      }),
      JSON.stringify({
        ts: "2026-10-30T11:40:00Z",
        event: "state-written",
        task: null,
        node: "P2-N002",
        session: VIEW_SESSION,
        note: "node action approve-start",
        kind: "approve-start",
      }),
      JSON.stringify({
        ts: "2026-10-30T13:45:00Z",
        event: "state-written",
        task: null,
        node: "P2-N002",
        session: VIEW_SESSION,
        note: "node action accept-review",
        kind: "accept-review",
      }),
      JSON.stringify({
        ts: "2026-10-30T15:15:00Z",
        event: "state-written",
        task: null,
        node: "P2-N002",
        session: VIEW_SESSION,
        note: "owner free text, no kind",
      }),
      mergeWatchOpenLine({
        ts: "2026-10-30T09:45:00Z",
        repository: "majodali/project-orchestrator-service",
        sha: "a".repeat(40),
        pr: PRa,
        node: "P2-N002",
        task: "T101",
        session: null,
      }),
      mergeWatchOpenLine({
        ts: "2026-10-30T10:40:00Z",
        repository: "majodali/project-orchestrator-service",
        sha: "b".repeat(40),
        pr: PRb,
        node: "P2-N002",
        task: "T102",
        session: null,
      }),
      mergeWatchOpenLine({
        ts: "2026-10-30T13:45:00Z",
        repository: "majodali/project-orchestrator-service",
        sha: "c".repeat(40),
        pr: PRd,
        node: "P2-N002",
        task: "T105",
        session: null,
      }),
      mergeWatchOpenLine({
        ts: "2026-10-30T14:25:00Z",
        repository: "majodali/project-orchestrator-service",
        sha: "d".repeat(40),
        pr: PRe,
        node: "P2-N002",
        task: "T107",
        session: null,
      }),
      mergeWatchOpenLine({
        ts: "2026-10-30T17:35:00Z",
        repository: "majodali/project-orchestrator-service",
        sha: "e".repeat(40),
        pr: PRh,
        node: "P2-N002",
        task: "T110",
        session: null,
      }),
      prRevertedLine({ ts: "2026-10-30T16:30:00Z", node: "P2-N002", pr: PRf }),
      viewFocusLine({
        ts: "2026-10-30T09:30:00Z",
        project: PROJECT,
        seconds: 600,
      }),
      viewFocusLine({
        ts: "2026-10-30T13:00:00Z",
        project: PROJECT,
        seconds: 450,
      }),
      runAttentionLine({
        ts: "2026-10-30T17:45:00Z",
        node: "P2-N002",
        number: 1,
        minutes: 90,
      }),
      JSON.stringify({
        ts: "2026-10-30T09:00:00Z",
        event: "fired",
        node: "P2-N002",
        step: "execute",
        task: "trig_1",
        session: null,
      }),
      JSON.stringify({
        ts: "2026-10-30T09:00:00Z",
        event: "fired-session",
        node: "P2-N002",
        step: "execute",
        task: "trig_1",
        sessionId: "session_aaaaaaaaaaaaaaaaaaaa",
        sessionUrl: "https://claude.ai/code/session_aaaaaaaaaaaaaaaaaaaa",
      }),
      JSON.stringify({
        ts: "2026-10-30T12:00:00Z",
        event: "fired",
        node: "P2-N003",
        step: "verify",
        task: "trig_2",
        session: null,
      }),
    ].join("\n") + "\n";
  repo.setFile(SHA_A, journalPathFor(NOW), lines);
  return repo;
}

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

  it("records one real run's own figures size, over a representative ten-task fixture (criterion 10)", async () => {
    const app = appOver(repoWithRealisticRun());
    const result = await call(app, "run_read", { node: "P2-N002" });
    expect(result.isError).toBeUndefined();
    const measures = result.structuredContent!.measures as Record<
      string,
      unknown
    >;

    // Sanity: the shapes criteria 6, 8 and 9 add are all here, not just
    // the two-task fixture's ownerActions/focus/attentionMinutes/PRs/
    // findings above.
    expect(measures.reviewRounds).toEqual({
      inAll: 2,
      perNode: { "P2-N002": 2 },
    });
    // Every execute task on the node opened after the blocked verify's
    // close counts as rework (T105, T107, T108, T109, T110): the
    // function does not distinguish "the fix" from later unrelated
    // work on the same node.
    expect(measures.rework).toEqual({ inAll: 5, perNode: { "P2-N002": 5 } });
    expect(measures.findingsByKind).toEqual({
      defect: 1,
      "test-gap": 1,
      process: 1,
    });
    const usage = measures.usage as Record<string, unknown>;
    expect(usage.noCostTaskCount).toBe(4);
    expect(usage.noCostTasks).toEqual(["T103", "T104", "T106", "T108"]);
    const modelsPerRole = measures.modelsPerRole as Record<string, unknown>;
    expect(Object.keys(modelsPerRole).sort()).toEqual([
      "implementer",
      "reviewer",
    ]);

    // RU-019: the measurement is met by the number itself being
    // recorded, whichever way it falls — not by a bare "under budget"
    // comparison over a fixture too small to resemble a real run's
    // size. Ten tasks, eight pull requests, two review rounds, one
    // rework, three finding kinds and four distinct models (one task
    // with none) answer at this fixed size, well inside the 16 KB
    // bound; `shortened` stays absent because nothing had to be cut.
    expect(measures.shortened).toBeUndefined();
    expect(answerBytes(measures)).toBe(4458);
  });
});
