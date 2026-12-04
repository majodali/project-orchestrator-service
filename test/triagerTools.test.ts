import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../src/httpApp.js";
import { journalPathFor, StateStore } from "../src/model/store.js";
import { parseTriagerJournal } from "../src/triager/ledger.js";
import { node, stateJson, task } from "./support/states.js";
import {
  FAKE_MCP_TOKEN,
  FakeRepository,
  SHA_A,
  viewEnv,
} from "./support/view.js";

/** The triager's one tool (P2-N211): `task_check_quiet`. */

const ORIGINAL_ENV = { ...process.env };
const NOW = new Date("2026-12-02T00:00:00Z");

function repoWith(triagerEnabled: boolean, quietMinutes = 45): FakeRepository {
  const repo = new FakeRepository();
  repo.heads.set("main", SHA_A);
  const state = {
    schema: 0 as const,
    project: "majodali/project-orchestrator",
    nodes: [node({ id: "P9-N001", title: "A node", stage: "executing" })],
    tasks: [
      task({
        id: "T900",
        node: "P9-N001",
        status: "open" as const,
        session: "session_abc",
        opened: "2026-12-01T23:00:00Z", // 60 minutes before NOW
        closed: null,
      }),
    ],
    decisions: [],
  };
  repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
  repo.setFile(
    SHA_A,
    "orchestration/orchestrator.json",
    JSON.stringify({
      triager: {
        enabled: triagerEnabled,
        trig: "trig_triager",
        secret: "agent/triager",
        quietMinutes,
      },
    }),
  );
  repo.setFile(SHA_A, journalPathFor(NOW), "");
  return repo;
}

function appOver(repo: FakeRepository) {
  const store = new StateStore({ reader: repo, writer: repo, now: () => NOW });
  const runtime = {
    settingsReader: repo,
    getToken: async () => "sk-ant-oat01-fake",
    fire: async () => {
      throw new Error("task_check_quiet must never call fire");
    },
    now: () => NOW,
  };
  return createApp({
    state: { store, now: () => NOW },
    triager: { store, runtime, now: () => NOW },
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
  const body = (await res.json()) as {
    result: {
      isError?: boolean;
      structuredContent?: Record<string, unknown>;
      content: Array<{ text: string }>;
    };
  };
  return body.result;
}

function journalAt(repo: FakeRepository): string {
  return repo.files.get(repo.heads.get("main")!)!.get(journalPathFor(NOW))!;
}

beforeEach(() => viewEnv());
afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

describe("task_check_quiet", () => {
  it("raises an open task gone quiet past quietMinutes, naming it (criterion 1, 2, 3)", async () => {
    const repo = repoWith(true);
    const app = appOver(repo);

    const result = await call(app, "task_check_quiet", {});
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent?.quiet).toEqual([
      {
        task: "T900",
        node: "P9-N001",
        step: "execute",
        session: "session_abc",
        minutesQuiet: 60,
      },
    ]);

    const { taskQuietRaised } = parseTriagerJournal(journalAt(repo));
    expect(taskQuietRaised).toHaveLength(1);
  });

  it("is a no-op while the triager is off", async () => {
    const repo = repoWith(false);
    const app = appOver(repo);

    const result = await call(app, "task_check_quiet", {});
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent?.quiet).toEqual([]);
    expect(repo.commits).toHaveLength(0);
  });

  it("does not raise a task under quietMinutes since its last write", async () => {
    const repo = repoWith(true, 120);
    const app = appOver(repo);

    const result = await call(app, "task_check_quiet", {});
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent?.quiet).toEqual([]);
  });

  it("never starts a second triager session (no fire call)", async () => {
    const repo = repoWith(true);
    const app = appOver(repo);

    // appOver's fire() throws if ever called; a thrown error inside the
    // tool would surface as isError, so this also asserts no such call.
    const result = await call(app, "task_check_quiet", {});
    expect(result.isError).toBeUndefined();
  });
});
