import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../src/httpApp.js";
import {
  closeRefusedLine,
  stepOfferedLine,
} from "../src/model/measuresLedger.js";
import { journalPathFor, StateStore } from "../src/model/store.js";
import type {
  LeadTimeDetail,
  ProjectMeasuresWindowResult,
} from "../src/model/projectMeasures.js";
import type { State } from "../src/model/schema.js";
import { decision, node, stateJson, task } from "./support/states.js";
import {
  FAKE_MCP_TOKEN,
  FakePullRequests,
  FakeRepository,
  NOW,
  SHA_A,
  viewEnv,
} from "./support/view.js";

/**
 * `measures_read` (P5-N101, child 4, criterion 10), wired end to
 * end — the pure measure functions are tested on their own in
 * test/projectMeasures.test.ts.
 */

const ORIGINAL_ENV = { ...process.env };
const PROJECT = "majodali/project-orchestrator";
const VIEW = "the owner, in the view";

function sampleState(): State {
  return {
    schema: 0,
    project: PROJECT,
    nodes: [
      node({
        id: "P1-N001",
        title: "A part done this week",
        stage: "done",
        done: "2026-10-27",
        added: "2026-10-25T00:00:00Z",
      }),
    ],
    tasks: [
      task({
        id: "T001",
        node: "P1-N001",
        role: "implementer",
        tokens: { in: 100, out: 200 },
        costSource: "reported",
        opened: "2026-10-25T00:00:00Z",
        closed: "2026-10-27T00:00:00Z",
      }),
    ],
    decisions: [
      decision({
        id: "D001",
        question: "Why?",
        decided: "2026-10-27",
        opened: "2026-10-27T00:00:00Z",
        answeredBy: "view",
      }),
    ],
  };
}

function repoWith(
  state: State,
  settings?: Record<string, unknown>,
): FakeRepository {
  const repo = new FakeRepository();
  repo.heads.set("main", SHA_A);
  repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
  if (settings !== undefined) {
    repo.setFile(
      SHA_A,
      "orchestration/orchestrator.json",
      JSON.stringify(settings),
    );
  }
  const lines = [
    stepOfferedLine({
      ts: "2026-10-27T01:00:00Z",
      node: "P1-N002",
      step: "execute",
    }),
    closeRefusedLine({
      ts: "2026-10-27T02:00:00Z",
      task: "T002",
      node: "P1-N001",
      session: null,
      reason: "refused.",
    }),
    JSON.stringify({
      ts: "2026-10-27T03:00:00Z",
      event: "state-written",
      task: null,
      node: "P1-N001",
      session: VIEW,
      note: "node_update P1-N001: hold lifted.",
      kind: "lift-hold",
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

describe("measures_read", () => {
  it("answers five windows, nearest first, each naming every measure's value, unit, direction and source", async () => {
    const app = appOver(repoWith(sampleState()));
    const result = await call(app, "measures_read", {});
    expect(result.isError).toBeUndefined();
    const windows = result.structuredContent!
      .windows as ProjectMeasuresWindowResult[];
    expect(windows).toHaveLength(5);
    // Nearest first (the last 7 days), oldest last.
    expect(windows[0]!.label).toBe("the last 7 days");
    expect(Date.parse(windows[0]!.until)).toBe(NOW.getTime());
    for (const w of windows) {
      for (const key of [
        "decisionWait",
        "offeredStepWait",
        "bareFires",
        "reworkAndRefusals",
        "costPerNodeDone",
        "handActions",
        "leadTime",
      ] as const) {
        const figure = w.measures[key];
        expect(typeof figure.unit).toBe("string");
        expect(typeof figure.direction).toBe("string");
        expect(typeof figure.source).toBe("string");
        expect(figure.value === null || typeof figure.value === "number").toBe(
          true,
        );
        if (figure.value === null) expect(typeof figure.reason).toBe("string");
      }
    }
  });

  it("reads real figures in the last-7-days window, from the state and the journal", async () => {
    const app = appOver(repoWith(sampleState()));
    const result = await call(app, "measures_read", {});
    const windows = result.structuredContent!
      .windows as ProjectMeasuresWindowResult[];
    const lastWeek = windows[0]!;
    expect(lastWeek.measures.leadTime.value).toBe(2);
    expect(lastWeek.measures.costPerNodeDone.value).toBe(300);
    expect(lastWeek.measures.decisionWait.value).toBe(0);
    expect(lastWeek.measures.handActions.value).toBe(1);
    expect(lastWeek.measures.reworkAndRefusals).toMatchObject({
      value: 1,
      detail: { refusedCloses: 1, refusedMerges: 0, reworkInAll: 0 },
    });
  });

  it("accepts an explicit `until` to anchor the five windows", async () => {
    const app = appOver(repoWith(sampleState()));
    const result = await call(app, "measures_read", {
      until: "2026-11-06T12:00:00Z",
    });
    const windows = result.structuredContent!
      .windows as ProjectMeasuresWindowResult[];
    expect(windows[0]!.until).toBe("2026-11-06T12:00:00Z");
    // The sample's events now fall in the window one back.
    expect(windows[0]!.measures.leadTime.value).toBeNull();
    expect(windows[1]!.measures.leadTime.value).toBe(2);
  });

  it("refuses a malformed `until`", async () => {
    const app = appOver(repoWith(sampleState()));
    const result = await call(app, "measures_read", { until: "not a date" });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("refused");
  });

  it("reads improve.minimumPerCell for leadTime's byComplexity and byValue (P5-N121, child 2)", async () => {
    const state: State = {
      schema: 0,
      project: PROJECT,
      nodes: [
        node({
          id: "P1-N001",
          title: "A part rated by complexity",
          stage: "done",
          done: "2026-10-27",
          added: "2026-10-25T00:00:00Z",
          complexity: {
            level: 3,
            basis: "estimate",
            at: "2026-10-20T00:00:00Z",
            by: "owner",
          },
        }),
      ],
      tasks: [],
      decisions: [],
    };
    const app = appOver(repoWith(state, { improve: { minimumPerCell: 1 } }));
    const result = await call(app, "measures_read", {});
    const windows = result.structuredContent!
      .windows as ProjectMeasuresWindowResult[];
    const detail = windows[0]!.measures.leadTime
      .detail as unknown as LeadTimeDetail;
    expect(detail.minimumPerCell).toBe(1);
    expect(detail.byComplexity["3"]).toMatchObject({ median: 2, count: 1 });
    expect(detail.coverage.complexity).toMatchObject({
      estimate: 1,
      model: 0,
      none: 0,
    });
  });

  it("falls back to the default minimumPerCell (3) when the setting is absent", async () => {
    const state: State = {
      schema: 0,
      project: PROJECT,
      nodes: [
        node({
          id: "P1-N001",
          title: "A part rated by complexity",
          stage: "done",
          done: "2026-10-27",
          added: "2026-10-25T00:00:00Z",
          complexity: {
            level: 3,
            basis: "estimate",
            at: "2026-10-20T00:00:00Z",
            by: "owner",
          },
        }),
      ],
      tasks: [],
      decisions: [],
    };
    const app = appOver(repoWith(state));
    const result = await call(app, "measures_read", {});
    const windows = result.structuredContent!
      .windows as ProjectMeasuresWindowResult[];
    const detail = windows[0]!.measures.leadTime
      .detail as unknown as LeadTimeDetail;
    expect(detail.minimumPerCell).toBe(3);
    expect(detail.byComplexity["3"]).toMatchObject({ median: null, count: 1 });
  });
});
