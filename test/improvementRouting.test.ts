import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../src/httpApp.js";
import { StateStore } from "../src/model/store.js";
import type { State } from "../src/model/schema.js";
import { node, stateJson } from "./support/states.js";
import {
  FAKE_MCP_TOKEN,
  FakeRepository,
  NOW,
  viewEnv,
} from "./support/view.js";

/**
 * An entry marked `about: "orchestrator"` is copied into
 * `improve.orchestratorProject`'s own list, naming this project and
 * the entry it came from; absent, it stays only here (P5-N101, child
 * 10, criterion 16).
 */

const ORIGINAL_ENV = { ...process.env };

function plan(): State {
  return {
    schema: 0,
    project: "majodali/project-orchestrator",
    nodes: [
      node({ id: "P1-N002", title: "The part to build", stage: "specified" }),
    ],
    tasks: [],
    decisions: [],
    lines: { P1: { name: "The founding line", purpose: "Everything here." } },
  };
}

function repoWith(
  state: State,
  settings?: Record<string, unknown>,
): FakeRepository {
  const repo = new FakeRepository();
  repo.heads.set("main", "a".repeat(40));
  repo.setFile(
    repo.heads.get("main")!,
    "orchestration/state.json",
    stateJson(state),
  );
  if (settings !== undefined) {
    repo.setFile(
      repo.heads.get("main")!,
      "orchestration/orchestrator.json",
      JSON.stringify(settings),
    );
  }
  return repo;
}

function appOver(repo: FakeRepository, otherRepo?: FakeRepository) {
  const store = new StateStore({ reader: repo, writer: repo, now: () => NOW });
  return createApp({
    state: {
      store,
      now: () => NOW,
      ...(otherRepo
        ? {
            otherProjectStore: () =>
              new StateStore({
                reader: otherRepo,
                writer: otherRepo,
                now: () => NOW,
              }),
          }
        : {}),
    },
  });
}

async function call(
  app: ReturnType<typeof createApp>,
  name: string,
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
      params: { name, arguments: args },
    }),
  });
  const body = (await res.json()) as { result: Record<string, unknown> };
  return body.result as {
    isError?: boolean;
    structuredContent?: Record<string, unknown>;
    content: Array<{ text: string }>;
  };
}

function stateAtHead(repo: FakeRepository): State {
  return JSON.parse(
    repo.files.get(repo.heads.get("main")!)!.get("orchestration/state.json")!,
  ) as State;
}

beforeEach(() => viewEnv());
afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

describe("improvement_add about: orchestrator (P5-N101, child 10, criterion 16)", () => {
  it("copies the entry into improve.orchestratorProject's own list, naming the project and entry it came from", async () => {
    const repo = repoWith(plan(), {
      improve: { orchestratorProject: "majodali/other-project" },
    });
    const other = new FakeRepository();
    other.heads.set("main", "b".repeat(40));
    other.setFile(
      other.heads.get("main")!,
      "orchestration/state.json",
      stateJson({ ...plan(), project: "majodali/other-project", nodes: [] }),
    );
    const app = appOver(repo, other);

    const result = await call(app, "improvement_add", {
      place: { node: "P1-N002" },
      text: "This step's criteria read ambiguously across two documents.",
      source: "session",
      session: "session_implementer",
      about: "orchestrator",
    });
    expect(result.isError).toBeUndefined();
    const entryId = (result.structuredContent as { entry: string }).entry;

    const here = stateAtHead(repo);
    expect(here.improvements).toEqual([
      {
        id: entryId,
        at: NOW.toISOString().replace(/\.\d{3}Z$/, "Z"),
        source: "session",
        by: "session_implementer",
        place: { node: "P1-N002" },
        text: "This step's criteria read ambiguously across two documents.",
        about: "orchestrator",
      },
    ]);

    const there = stateAtHead(other);
    expect(there.improvements).toEqual([
      {
        id: "IE-1",
        at: NOW.toISOString().replace(/\.\d{3}Z$/, "Z"),
        source: "session",
        by: "session_implementer",
        place: { tool: "majodali/project-orchestrator" },
        text: "This step's criteria read ambiguously across two documents.",
        about: "orchestrator",
        from: { project: "majodali/project-orchestrator", entry: entryId },
      },
    ]);
  });

  it("stays only in this project's own list when about is absent", async () => {
    const repo = repoWith(plan(), {
      improve: { orchestratorProject: "majodali/other-project" },
    });
    const other = new FakeRepository();
    other.heads.set("main", "b".repeat(40));
    other.setFile(
      other.heads.get("main")!,
      "orchestration/state.json",
      stateJson({ ...plan(), project: "majodali/other-project", nodes: [] }),
    );
    const app = appOver(repo, other);

    const result = await call(app, "improvement_add", {
      place: { node: "P1-N002" },
      text: "Friction about this project's own product.",
      source: "owner",
      session: "the owner, in the view",
    });
    expect(result.isError).toBeUndefined();

    expect(stateAtHead(repo).improvements![0]!.about).toBeUndefined();
    expect(stateAtHead(other).improvements).toBeUndefined();
  });

  it("is a no-op when orchestratorProject is not configured", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);

    const result = await call(app, "improvement_add", {
      place: { node: "P1-N002" },
      text: "About the orchestrator, but nowhere configured to send it.",
      source: "session",
      session: "session_implementer",
      about: "orchestrator",
    });
    expect(result.isError).toBeUndefined();
    const s = stateAtHead(repo);
    expect(s.improvements).toHaveLength(1);
    expect(s.improvements![0]!.about).toBe("orchestrator");
  });

  it("does not copy to itself when orchestratorProject names this project", async () => {
    const repo = repoWith(plan(), {
      improve: { orchestratorProject: "majodali/project-orchestrator" },
    });
    const app = appOver(repo);

    const result = await call(app, "improvement_add", {
      place: { node: "P1-N002" },
      text: "Already in the orchestrator's own list.",
      source: "service",
      session: "service",
      about: "orchestrator",
    });
    expect(result.isError).toBeUndefined();
    expect(stateAtHead(repo).improvements).toHaveLength(1);
  });

  it("is a no-op when orchestratorProject is malformed", async () => {
    const repo = repoWith(plan(), {
      improve: { orchestratorProject: "not-a-project-id" },
    });
    const app = appOver(repo);

    const result = await call(app, "improvement_add", {
      place: { node: "P1-N002" },
      text: "About the orchestrator, malformed setting.",
      source: "session",
      session: "session_implementer",
      about: "orchestrator",
    });
    expect(result.isError).toBeUndefined();
    expect(stateAtHead(repo).improvements).toHaveLength(1);
  });
});
