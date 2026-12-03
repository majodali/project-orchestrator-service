import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../src/httpApp.js";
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
 * `run_read`'s figures block (P6-N011, child A): every figure of a
 * run's window, through the tool itself.
 */

const ORIGINAL_ENV = { ...process.env };

function sampleRunState(): State {
  return {
    schema: 0,
    project: "majodali/project-orchestrator-service",
    nodes: [
      node({
        id: "P1-N001",
        title: "The budgeted node",
        stage: "executing",
        budget: { pullRequests: null, until: "2026-12-31" },
      }),
    ],
    tasks: [
      task({
        id: "T001",
        node: "P1-N001",
        step: "execute",
        status: "closed",
        role: "implementer",
        model: "m1",
        tokens: { in: 10, out: 5 },
        costSource: "transcript",
        opened: "2026-10-01T01:00:00Z",
        closed: "2026-10-01T02:00:00Z",
        pr: "o/r#1",
      }),
    ],
    decisions: [],
  };
}

function repoWith(state: State, journalLines: string[] = []): FakeRepository {
  const repo = new FakeRepository();
  repo.heads.set("main", SHA_A);
  repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
  if (journalLines.length > 0) {
    repo.setFile(SHA_A, journalPathFor(NOW), journalLines.join("\n") + "\n");
  }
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
  args: Record<string, unknown>,
) {
  const res = await app.request("/mcp", {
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

describe("run_read: figures", () => {
  it("answers the figures block for a run with a run-started line", async () => {
    const repo = repoWith(sampleRunState(), [
      JSON.stringify({
        ts: "2026-10-01T00:00:00Z",
        event: "run-started",
        node: "P1-N001",
        number: 1,
        budget: { pullRequests: null, until: "2026-12-31" },
      }),
    ]);
    const app = appOver(repo);
    const result = await call(app, "run_read", { node: "P1-N001" });
    expect(result.isError).toBeUndefined();
    const figures = result.structuredContent!.figures as Record<
      string,
      unknown
    >;
    expect(figures).not.toBeNull();
    expect((figures.pullRequests as Record<string, unknown>).opened).toBe(1);
    expect((figures.measure as Record<string, unknown>).findingKinds).toEqual([
      "criterion-unmet",
      "defect",
      "test-gap",
      "process",
      "documentation",
      "cost",
    ]);
    expect(result.structuredContent!.figuresReason).toBeUndefined();
  });

  it("answers null with a reason when the run's start lies outside the journal months read", async () => {
    const repo = repoWith(sampleRunState(), [
      JSON.stringify({
        ts: "2026-10-01T00:00:00Z",
        event: "run-ended",
        node: "P1-N001",
        number: 1,
        startedAt: null,
        reason: "done",
        figures: { pullRequests: 1, untilPassed: false },
        mailbox: null,
      }),
    ]);
    const app = appOver(repo);
    const result = await call(app, "run_read", { node: "P1-N001" });
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent!.figures).toBeNull();
    expect(result.structuredContent!.figuresReason).toContain("journal months");
  });
});
