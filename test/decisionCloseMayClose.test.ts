import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../src/httpApp.js";
import {
  ACKNOWLEDGE_ANSWER,
  REPORT_QUESTION_PREFIX,
  runNowAnswerFor,
} from "../src/fire/decide.js";
import { journalPathFor, StateStore } from "../src/model/store.js";
import type { State } from "../src/model/schema.js";
import { decision, node, stateJson } from "./support/states.js";
import {
  FAKE_MCP_TOKEN,
  FakeRepository,
  SHA_A,
  viewEnv,
} from "./support/view.js";

/**
 * `decision_close`'s `triager.mayClose` authority (P5-N044,
 * specification criterion 13): a too-many-attempts report whose fires
 * have since been answered closes with neither `task` nor
 * `ownerInstruction`, verified fresh against the journal; a kind not
 * on `mayClose`, or one that does not verify, falls back to the
 * ordinary refusal, and an `ownerInstruction` alongside an otherwise
 * eligible close is refused outright.
 */

const ORIGINAL_ENV = { ...process.env };
const NOW = new Date("2026-12-02T12:00:00Z");
const PREFIX = REPORT_QUESTION_PREFIX["too-many-attempts"];
const QUESTION = `${PREFIX}: P1-N001 execute has been fired twice since its last close with no task opened by the sessions those fires started.`;
const SESSION = "session_abcdefghij123456";

function baseState(): State {
  return {
    schema: 0,
    project: "majodali/project-orchestrator",
    nodes: [
      node({ id: "P1-N001", title: "A node", stage: "specified" }),
      node({ id: "P1-N002", title: "An unrelated node", stage: "specified" }),
    ],
    tasks: [],
    decisions: [
      decision({
        id: "D001",
        node: "P1-N001",
        question: QUESTION,
        options: [ACKNOWLEDGE_ANSWER, runNowAnswerFor("P1-N001")],
        default: ACKNOWLEDGE_ANSWER,
      }),
    ],
  };
}

const ANSWERED_JOURNAL = [
  JSON.stringify({
    ts: "2026-12-01T00:00:00Z",
    event: "fired",
    node: "P1-N001",
    step: "execute",
    task: "trig_impl",
    session: null,
  }),
  JSON.stringify({
    ts: "2026-12-01T01:00:00Z",
    event: "fired",
    node: "P1-N001",
    step: "execute",
    task: "trig_impl",
    session: null,
  }),
  JSON.stringify({
    ts: "2026-12-01T01:00:00Z",
    event: "fired-session",
    node: "P1-N001",
    step: "execute",
    task: "trig_impl",
    sessionId: SESSION,
    sessionUrl: `https://claude.ai/code/${SESSION}`,
  }),
  JSON.stringify({
    ts: "2026-12-01T01:05:00Z",
    event: "state-written",
    task: "T900",
    node: "P1-N001",
    session: SESSION,
    note: "task_open T900 on P1-N001, execute",
  }),
].join("\n");

const UNANSWERED_JOURNAL = [
  JSON.stringify({
    ts: "2026-12-01T00:00:00Z",
    event: "fired",
    node: "P1-N001",
    step: "execute",
    task: "trig_impl",
    session: null,
  }),
  JSON.stringify({
    ts: "2026-12-01T01:00:00Z",
    event: "fired",
    node: "P1-N001",
    step: "execute",
    task: "trig_impl",
    session: null,
  }),
].join("\n");

function repoWith(
  journal: string,
  mayClose: readonly string[] = ["fire-report-answered"],
  triagerEnabled = true,
): FakeRepository {
  const repo = new FakeRepository();
  repo.heads.set("main", SHA_A);
  repo.setFile(SHA_A, "orchestration/state.json", stateJson(baseState()));
  repo.setFile(SHA_A, journalPathFor(NOW), journal + "\n");
  repo.setFile(
    SHA_A,
    "orchestration/orchestrator.json",
    JSON.stringify({ triager: { enabled: triagerEnabled, mayClose } }),
  );
  return repo;
}

function appOver(repo: FakeRepository) {
  const store = new StateStore({ reader: repo, writer: repo, now: () => NOW });
  const triager = {
    settingsReader: repo,
    getToken: async () => "sk-ant-oat01-fake",
    fire: async () => ({
      type: "routine_fire" as const,
      claudeCodeSessionId: "",
      claudeCodeSessionUrl: "",
    }),
    now: () => NOW,
  };
  return createApp({ state: { store, now: () => NOW, triager } });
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

function stateAtHead(repo: FakeRepository): State {
  return JSON.parse(
    repo.files.get(repo.heads.get("main")!)!.get("orchestration/state.json")!,
  ) as State;
}

beforeEach(() => viewEnv());
afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

describe("decision_close under triager.mayClose", () => {
  it("closes with neither task nor ownerInstruction once the report's fires are answered", async () => {
    const repo = repoWith(ANSWERED_JOURNAL);
    const app = appOver(repo);
    const result = await call(app, "decision_close", {
      decisionId: "D001",
      chosen: ACKNOWLEDGE_ANSWER,
      session: "session_triager_body",
    });
    expect(result.isError).toBeUndefined();
    const d = stateAtHead(repo).decisions.find((x) => x.id === "D001")!;
    expect(d.chosen).toBe(ACKNOWLEDGE_ANSWER);
    expect(d.answeredBy).toBe("session_triager_body");
    expect(d.ownerWords).toBeNull();
  });

  it("refuses when the report's fires are not yet answered", async () => {
    const repo = repoWith(UNANSWERED_JOURNAL);
    const app = appOver(repo);
    const result = await call(app, "decision_close", {
      decisionId: "D001",
      chosen: ACKNOWLEDGE_ANSWER,
      session: "session_triager_body",
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("not under a task");
  });

  it("refuses when the kind is not on mayClose", async () => {
    const repo = repoWith(ANSWERED_JOURNAL, []);
    const app = appOver(repo);
    const result = await call(app, "decision_close", {
      decisionId: "D001",
      chosen: ACKNOWLEDGE_ANSWER,
      session: "session_triager_body",
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("not under a task");
  });

  it("refuses when the triager tier is disabled", async () => {
    const repo = repoWith(ANSWERED_JOURNAL, ["fire-report-answered"], false);
    const app = appOver(repo);
    const result = await call(app, "decision_close", {
      decisionId: "D001",
      chosen: ACKNOWLEDGE_ANSWER,
      session: "session_triager_body",
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("not under a task");
  });

  it("refuses an ownerInstruction accompanying an otherwise-eligible close", async () => {
    const repo = repoWith(ANSWERED_JOURNAL);
    const app = appOver(repo);
    const result = await call(app, "decision_close", {
      decisionId: "D001",
      chosen: ACKNOWLEDGE_ANSWER,
      session: "session_triager_body",
      ownerInstruction: "the owner said to acknowledge it",
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("mayClose");
    const d = stateAtHead(repo).decisions.find((x) => x.id === "D001")!;
    expect(d.chosen).toBeNull();
  });

  it("still closes normally under a task, unaffected by mayClose", async () => {
    const repo = repoWith(ANSWERED_JOURNAL);
    const app = appOver(repo);
    const opened = await call(app, "task_open", {
      nodeId: "P1-N002",
      step: "execute",
      taken: "assistant",
    });
    const taskId = (opened.structuredContent as { taskId: string }).taskId;
    const result = await call(app, "decision_close", {
      decisionId: "D001",
      chosen: runNowAnswerFor("P1-N001"),
      session: "session_attached",
      task: taskId,
    });
    expect(result.isError).toBeUndefined();
    const d = stateAtHead(repo).decisions.find((x) => x.id === "D001")!;
    expect(d.chosen).toBe(runNowAnswerFor("P1-N001"));
  });
});
