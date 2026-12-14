import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../src/httpApp.js";
import {
  ACKNOWLEDGE_ANSWER,
  REPORT_QUESTION_PREFIX,
} from "../src/fire/decide.js";
import { journalPathFor, StateStore } from "../src/model/store.js";
import type { State } from "../src/model/schema.js";
import { decision, node, stateJson } from "./support/states.js";
import {
  FAKE_MCP_TOKEN,
  FakePullRequests,
  FakeRepository,
  SHA_A,
  viewEnv,
} from "./support/view.js";

/**
 * `decision_close`'s fourth authority, `approvedBy` (P2-N300): a
 * session closes a decision by citing the standing decision that
 * allows it, with neither `task` nor `ownerInstruction`, and the
 * closed decision records that citation and the closing session
 * (criteria 1, 4, 7, 8, 10, 11, 12, 18).
 */

const ORIGINAL_ENV = { ...process.env };
const NOW = new Date("2026-12-14T12:00:00Z");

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
        id: "D423",
        node: null,
        question: "May the attached assistant close low-risk decisions?",
        chosen: "yes, with the stated exclusions",
        default: "yes, with the stated exclusions",
        standing: true,
        decided: "2026-12-03",
        answeredBy: "view",
      }),
      decision({
        id: "D760",
        node: "P1-N001",
        question: "A repeat question the owner already answered?",
        default: "acknowledge",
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
  if (settings) {
    repo.setFile(
      SHA_A,
      "orchestration/orchestrator.json",
      JSON.stringify(settings),
    );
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

function journalLines(repo: FakeRepository): string[] {
  return repo.files
    .get(repo.heads.get("main")!)!
    .get(journalPathFor(NOW))!
    .trim()
    .split("\n");
}

beforeEach(() => viewEnv());
afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

describe("decision_close under approvedBy", () => {
  it("closes with neither task nor ownerInstruction, citing the default set (criterion 1)", async () => {
    const repo = repoWith(baseState());
    const app = appOver(repo);
    const result = await call(app, "decision_close", {
      decisionId: "D760",
      chosen: "acknowledge",
      approvedBy: "D423",
      session: "session_attached",
    });
    expect(result.isError).toBeUndefined();
    const d = stateAtHead(repo).decisions.find((x) => x.id === "D760")!;
    expect(d.chosen).toBe("acknowledge");
    expect(d.answeredBy).toBe("session_attached");
    expect(d.ownerWords).toBeNull();
    expect(d.approvedBy).toBe("D423");
  });

  it("names the cited decision in the journal's state-written note (criterion 1, 12)", async () => {
    const repo = repoWith(baseState());
    const app = appOver(repo);
    await call(app, "decision_close", {
      decisionId: "D760",
      chosen: "acknowledge",
      approvedBy: "D423",
      session: "session_attached",
    });
    const note = journalLines(repo)
      .map((l) => JSON.parse(l) as { note: string })
      .find((l) => l.note?.startsWith("decision_close"))!.note;
    expect(note).toContain("decision_close D760: acknowledge");
    expect(note).toContain("approvedBy D423");
  });

  it("refuses approvedBy naming an unknown decision, with nothing committed (criterion 2)", async () => {
    const repo = repoWith(baseState());
    const app = appOver(repo);
    const before = repo.commits.length;
    const result = await call(app, "decision_close", {
      decisionId: "D760",
      chosen: "acknowledge",
      approvedBy: "D999",
      session: "session_attached",
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("D999");
    expect(result.content[0]!.text).toContain("not a decision");
    expect(repo.commits).toHaveLength(before);
  });

  it("refuses approvedBy naming a decision outside the citable set, naming the set (criterion 3)", async () => {
    const state = baseState();
    const repo = repoWith(state, { standingCloses: { citable: ["D704"] } });
    const app = appOver(repo);
    const result = await call(app, "decision_close", {
      decisionId: "D760",
      chosen: "acknowledge",
      approvedBy: "D423",
      session: "session_attached",
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("outside the citable set (D704)");
  });

  it("accepts approvedBy naming a decision a replaced settings citable set allows (criterion 3)", async () => {
    const state = baseState();
    state.decisions.push(
      decision({
        id: "D900",
        node: null,
        question: "A project-specific precedent?",
        chosen: "yes",
        default: "yes",
        standing: true,
        decided: "2026-12-10",
      }),
    );
    const repo = repoWith(state, { standingCloses: { citable: ["D900"] } });
    const app = appOver(repo);
    const result = await call(app, "decision_close", {
      decisionId: "D760",
      chosen: "acknowledge",
      approvedBy: "D900",
      session: "session_attached",
    });
    expect(result.isError).toBeUndefined();
  });

  it("refuses approvedBy alongside task, naming both (criterion 4)", async () => {
    const repo = repoWith(baseState());
    const app = appOver(repo);
    const opened = await call(app, "task_open", {
      nodeId: "P1-N002",
      step: "execute",
      taken: "assistant",
    });
    const taskId = (opened.structuredContent as { taskId: string }).taskId;
    const result = await call(app, "decision_close", {
      decisionId: "D760",
      chosen: "acknowledge",
      approvedBy: "D423",
      task: taskId,
      session: "session_attached",
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("approvedBy names D423");
    expect(result.content[0]!.text).toContain(
      "one close carries one authority",
    );
  });

  it("refuses approvedBy alongside ownerInstruction, naming both (criterion 4)", async () => {
    const repo = repoWith(baseState());
    const app = appOver(repo);
    const result = await call(app, "decision_close", {
      decisionId: "D760",
      chosen: "acknowledge",
      approvedBy: "D423",
      ownerInstruction: "the owner said to acknowledge it",
      session: "session_attached",
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("ownerInstruction is given");
  });

  it("refuses chosen that differs from the decision's own default, naming both cut strings (criterion 5)", async () => {
    const repo = repoWith(baseState());
    const app = appOver(repo);
    const result = await call(app, "decision_close", {
      decisionId: "D760",
      chosen: "do something else",
      approvedBy: "D423",
      session: "session_attached",
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain(
      "must choose the decision's own default",
    );
    expect(result.content[0]!.text).toContain("do something else");
    expect(result.content[0]!.text).toContain("acknowledge");
  });

  it("refuses a decision with no default, naming it (criterion 5)", async () => {
    const state = baseState();
    state.decisions.find((d) => d.id === "D760")!.default = null;
    const repo = repoWith(state);
    const app = appOver(repo);
    const result = await call(app, "decision_close", {
      decisionId: "D760",
      chosen: "acknowledge",
      approvedBy: "D423",
      session: "session_attached",
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("D760 carries no default");
  });

  it("refuses a close carrying standing: true, naming it (criterion 6)", async () => {
    const repo = repoWith(baseState());
    const app = appOver(repo);
    const result = await call(app, "decision_close", {
      decisionId: "D760",
      chosen: "acknowledge",
      approvedBy: "D423",
      standing: true,
      session: "session_attached",
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("may not carry standing: true");
    const d = stateAtHead(repo).decisions.find((x) => x.id === "D760")!;
    expect(d.chosen).toBeNull();
  });

  it("validates against the schema both before and after the field existed (criterion 8)", async () => {
    const state = baseState();
    const legacy = decision({
      id: "D500",
      node: "P1-N002",
      question: "closed before approvedBy existed",
      chosen: "yes",
      decided: "2026-01-01",
    });
    delete (legacy as { approvedBy?: string | null }).approvedBy;
    state.decisions.push(legacy);
    const repo = repoWith(state);
    const app = appOver(repo);
    const result = await call(app, "decision_close", {
      decisionId: "D760",
      chosen: "acknowledge",
      approvedBy: "D423",
      session: "session_attached",
    });
    expect(result.isError).toBeUndefined();
  });

  it("closes a parked decision on the same terms, finishing a deferred verify close (criterion 10)", async () => {
    const state = baseState();
    state.nodes.push(
      node({
        id: "P1-N003",
        title: "A verifying node",
        stage: "verifying",
      }),
      node({
        id: "P1-N004",
        kind: "check",
        title: "Verify P1-N003",
        stage: "specified",
        parent: "P1-N003",
        hold: { kind: "gated", reason: "a parked decision" },
      }),
    );
    state.decisions.push(
      decision({
        id: "D600",
        node: "P1-N003",
        question: "A parked question?",
        default: "acknowledge",
        parked: true,
      }),
    );
    const repo = repoWith(state);
    const app = appOver(repo);
    const result = await call(app, "decision_close", {
      decisionId: "D600",
      chosen: "acknowledge",
      approvedBy: "D423",
      session: "session_attached",
    });
    expect(result.isError).toBeUndefined();
    const after = stateAtHead(repo);
    expect(after.nodes.find((n) => n.id === "P1-N003")!.stage).toBe("done");
  });

  it("makes exactly one orchestrator.json read, as a close without approvedBy also does (criterion 18)", async () => {
    const citing = repoWith(baseState());
    await call(appOver(citing), "decision_close", {
      decisionId: "D760",
      chosen: "acknowledge",
      approvedBy: "D423",
      session: "session_attached",
    });
    const citingReads = citing.readCalls.filter(
      (c) => c.path === "orchestration/orchestrator.json",
    ).length;

    const plain = repoWith(baseState());
    await call(appOver(plain), "decision_close", {
      decisionId: "D760",
      chosen: "acknowledge",
      task: undefined,
      ownerInstruction: "go ahead and acknowledge it",
      session: "session_attached",
    });
    const plainReads = plain.readCalls.filter(
      (c) => c.path === "orchestration/orchestrator.json",
    ).length;

    expect(citingReads).toBe(plainReads);
  });
});

describe("approvedBy alongside a mayClose-eligible close (criterion 4)", () => {
  const PREFIX = REPORT_QUESTION_PREFIX["too-many-attempts"];
  const QUESTION = `${PREFIX}: P1-N001 execute has been fired twice since its last close with no task opened by the sessions those fires started.`;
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
      sessionId: "session_abcdefghij123456",
      sessionUrl: "https://claude.ai/code/session_abcdefghij123456",
    }),
    JSON.stringify({
      ts: "2026-12-01T01:05:00Z",
      event: "state-written",
      task: "T900",
      node: "P1-N001",
      session: "session_abcdefghij123456",
      note: "task_open T900 on P1-N001, execute",
    }),
  ].join("\n");

  it("refuses approvedBy naming D423 on a decision mayClose already authorizes", async () => {
    const state = baseState();
    state.decisions.push(
      decision({
        id: "D700",
        node: "P1-N001",
        question: QUESTION,
        options: [ACKNOWLEDGE_ANSWER],
        default: ACKNOWLEDGE_ANSWER,
      }),
    );
    const repo = repoWith(state, {
      triager: { enabled: true, mayClose: ["fire-report-answered"] },
    });
    repo.setFile(SHA_A, journalPathFor(NOW), ANSWERED_JOURNAL + "\n");
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });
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
    const app = createApp({ state: { store, now: () => NOW, triager } });
    const result = await call(app, "decision_close", {
      decisionId: "D700",
      chosen: ACKNOWLEDGE_ANSWER,
      approvedBy: "D423",
      session: "session_triager_body",
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("approvedBy names D423");
    expect(result.content[0]!.text).toContain("triager.mayClose");
    expect(result.content[0]!.text).toContain(
      "one close carries one authority",
    );
  });
});

describe("the tool's own description (criterion 11)", () => {
  it("states the exclusions the service does not check", async () => {
    const repo = repoWith(baseState());
    const app = appOver(repo);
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
        method: "tools/list",
      }),
    });
    const body = (await res.json()) as {
      result: { tools: Array<{ name: string; description: string }> };
    };
    const tool = body.result.tools.find((t) => t.name === "decision_close")!;
    expect(tool.description).toContain("new term");
    expect(tool.description).toContain("spending");
    expect(tool.description).toContain("action only the owner can take");
    expect(tool.description).toContain("later decision or merge");
  });
});
