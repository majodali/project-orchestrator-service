import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../src/httpApp.js";
import {
  journalPathFor,
  MAX_CONFLICT_RETRIES,
  StateStore,
  WriteAttemptsExhaustedError,
  WriteRefusedError,
} from "../src/model/store.js";
import type { State } from "../src/model/schema.js";
import { closeDecision } from "../src/model/mutations.js";
import { decision, node, sampleState, stateJson } from "./support/states.js";
import {
  FAKE_MCP_TOKEN,
  FakePullRequests,
  FakeRepository,
  FakeShowcaseFiles,
  NOW,
  SHA_A,
  viewEnv,
} from "./support/view.js";

/**
 * The state tools and the store (the rebuild plan, milestone 3): every
 * write is one commit on the default branch with the state file, its
 * two renderings and one journal event; a write the invariants refuse
 * commits nothing; a branch that moved is read again, up to
 * `MAX_CONFLICT_RETRIES` attempts (P2-N176).
 */

const ORIGINAL_ENV = { ...process.env };

function repoWith(state: State): FakeRepository {
  const repo = new FakeRepository();
  repo.heads.set("main", SHA_A);
  repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
  repo.setFile(
    SHA_A,
    journalPathFor(NOW),
    '{"ts":"2026-10-01T00:00:00Z","event":"accepted","task":"T001"}\n',
  );
  return repo;
}

function appOver(repo: FakeRepository) {
  const store = new StateStore({ reader: repo, writer: repo, now: () => NOW });
  return createApp({
    state: { store, now: () => NOW, pullRequests: new FakePullRequests() },
  });
}

/** The tools a session may call only under a task or on the owner's
 * instruction. A test that gives neither writes as the owner
 * dictated, so that it tests the write and not the authority. */
const GUARDED = new Set([
  "node_update",
  "node_add",
  "node_remove",
  "decision_open",
  "decision_close",
]);
const AS_OWNER = "the owner dictated this change";

function withAuthority(
  name: string,
  args: Record<string, unknown>,
): Record<string, unknown> {
  if (!GUARDED.has(name) || "task" in args || "ownerInstruction" in args) {
    return args;
  }
  return { ...args, ownerInstruction: AS_OWNER };
}

/** A test's bare `task_open` stands for a session claiming directly,
 * with no fired event behind it: it must name the way (P5-N010,
 * criterion 2), and the tests here are not testing which. */
function withTaken(
  name: string,
  args: Record<string, unknown>,
): Record<string, unknown> {
  if (name !== "task_open" || "taken" in args) return args;
  return { ...args, taken: "assistant" };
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
      params: { name, arguments: withAuthority(name, withTaken(name, args)) },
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

beforeEach(() => viewEnv());
afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

describe("plan_read", () => {
  it("answers every node with its class at the commit, and one node in full", async () => {
    const repo = repoWith(sampleState());
    const app = appOver(repo);
    const all = await call(app, "plan_read");
    expect(all.isError).toBeUndefined();
    const content = all.structuredContent!;
    expect(content.sha).toBe(SHA_A);
    expect(
      (content.nodes as Array<{ id: string; class: string }>).map(
        (n) => `${n.id}:${n.class}`,
      ),
    ).toContain("P1-N003:gated");
    expect((content.openDecisions as unknown[]).length).toBe(2);
    expect(content.counts).toMatchObject({ gated: 2, done: 1 });

    const one = await call(app, "plan_read", { node: "P1-N002" });
    const node = one.structuredContent!.node as {
      tasks: unknown[];
      decisions: unknown[];
      neededBy: string[];
      classLabel: string;
    };
    expect(node.tasks).toHaveLength(2);
    expect(node.decisions).toHaveLength(1);
    expect(node.neededBy).toEqual(["P1-N006"]);
    expect(node.classLabel).toBe("done");

    const missing = await call(app, "plan_read", { node: "P9-N999" });
    expect(missing.isError).toBe(true);
    expect(missing.content[0]!.text).toContain("no node P9-N999");
  });

  it("names what replaced a decision, and what it replaces, on the node's own record (P2-N129)", async () => {
    const state = sampleState();
    state.decisions.push(
      decision({
        id: "D920",
        node: "P1-N002",
        question: "Old?",
        chosen: "the old answer",
        decided: "2026-11-01",
        replacedBy: "D921",
      }),
      decision({
        id: "D921",
        node: "P1-N002",
        question: "Old?",
        chosen: "the new answer",
        decided: "2026-12-01",
        replaces: "D920",
      }),
    );
    const repo = repoWith(state);
    const app = appOver(repo);
    const read = await call(app, "plan_read", { node: "P1-N002" });
    const decisions = (
      read.structuredContent!.node as {
        decisions: Array<Record<string, unknown>>;
      }
    ).decisions;
    expect(decisions.find((d) => d.id === "D920")).toMatchObject({
      replacedBy: "D921",
    });
    expect(decisions.find((d) => d.id === "D921")).toMatchObject({
      replaces: "D920",
      replacedBy: null,
    });
  });

  it("answers the node index bare, and the ten fields with detail: true (P2-N103)", async () => {
    const app = appOver(repoWith(sampleState()));
    const bare = await call(app, "plan_read");
    const bareNode = (
      bare.structuredContent!.nodes as Array<Record<string, unknown>>
    ).find((n) => n.id === "P1-N003")!;
    expect(Object.keys(bareNode).sort()).toEqual([
      "class",
      "id",
      "stage",
      "title",
    ]);

    const detailed = await call(app, "plan_read", { detail: true });
    const detailedNode = (
      detailed.structuredContent!.nodes as Array<Record<string, unknown>>
    ).find((n) => n.id === "P1-N003")!;
    expect(Object.keys(detailedNode).sort()).toEqual(
      [
        "after",
        "class",
        "done",
        "hold",
        "id",
        "outcome",
        "parent",
        "stage",
        "start",
        "title",
      ].sort(),
    );
    expect(detailedNode).toMatchObject({
      outcome: "The part the owner reviews exists and works.",
      parent: "P1-N001",
      hold: { kind: "gated", reason: "owner review of the plan" },
    });
  });
});

describe("open_decisions", () => {
  it("answers nothing over a state with no open decision", async () => {
    const state = sampleState();
    state.decisions = state.decisions.filter((d) => d.chosen !== null);
    const repo = repoWith(state);
    const app = appOver(repo);
    const result = await call(app, "open_decisions");
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent!.decisions).toEqual([]);
  });

  it("answers every open decision across nodes, including one on a held node, with the node's title", async () => {
    const repo = repoWith(sampleState());
    const app = appOver(repo);
    const result = await call(app, "open_decisions");
    expect(result.isError).toBeUndefined();
    const content = result.structuredContent!;
    expect(content.sha).toBe(SHA_A);
    const decisions = content.decisions as Array<{
      id: string;
      node: string | null;
      nodeTitle: string | null;
      question: string;
      options: string[];
      default: string | null;
      rationale: string | null;
      task: string | null;
      session: string | null;
    }>;
    expect(decisions.map((d) => d.id).sort()).toEqual(["D001", "D002"]);
    const onHeldNode = decisions.find((d) => d.id === "D001")!;
    expect(onHeldNode).toMatchObject({
      node: "P1-N003",
      nodeTitle: "The part the owner reviews",
      question: "Which store holds the answers?",
      default: "git",
    });
    const projectDecision = decisions.find((d) => d.id === "D002")!;
    expect(projectDecision.node).toBeNull();
    expect(projectDecision.nodeTitle).toBeNull();
  });

  it("answers one node's own open decisions when `node` is given", async () => {
    const repo = repoWith(sampleState());
    const app = appOver(repo);
    const result = await call(app, "open_decisions", { node: "P1-N003" });
    expect(result.isError).toBeUndefined();
    const decisions = result.structuredContent!.decisions as Array<{
      id: string;
    }>;
    expect(decisions.map((d) => d.id)).toEqual(["D001"]);

    const missing = await call(app, "open_decisions", { node: "P9-N999" });
    expect(missing.isError).toBe(true);
    expect(missing.content[0]!.text).toContain("no node P9-N999");
  });

  it("names the closed decision an open one proposes to replace (P2-N129)", async () => {
    const state = sampleState();
    state.decisions.push(
      decision({
        id: "D930",
        node: "P1-N002",
        question: "Closed, soon to be proposed for replacement?",
        chosen: "the old answer",
        decided: "2026-11-01",
      }),
      decision({
        id: "D931",
        node: "P1-N002",
        question: "Closed, soon to be proposed for replacement?",
        default: "the new answer",
        replaces: "D930",
      }),
    );
    const repo = repoWith(state);
    const app = appOver(repo);
    const result = await call(app, "open_decisions");
    const decisions = result.structuredContent!.decisions as Array<
      Record<string, unknown>
    >;
    expect(decisions.find((d) => d.id === "D931")).toMatchObject({
      replaces: "D930",
    });
    const unrelated = decisions.find((d) => d.id === "D001")!;
    expect(Object.hasOwn(unrelated, "replaces")).toBe(false);
  });

  it("names the task and session that raised a decision, from the journal, both ways", async () => {
    const state = sampleState();
    state.decisions.push(
      decision({
        id: "D010",
        node: "P1-N001",
        question: "Opened directly: is this the right call?",
        default: "yes",
      }),
      decision({
        id: "D011",
        node: "P1-N004",
        question: "Asked at a task's close: which way?",
        default: "A",
        rationale: "Asked by T050 at close.",
      }),
      decision({
        id: "D012",
        node: "P1-N001",
        question: "A decision that predates the journal.",
        default: "yes",
      }),
    );
    const repo = repoWith(state);
    repo.setFile(
      SHA_A,
      journalPathFor(NOW),
      [
        '{"ts":"2026-11-01T00:00:00Z","event":"state-written","task":"T040","node":"P1-N001","session":"session_opener","note":"decision_open D010: Opened directly: is this the right call?"}',
        '{"ts":"2026-11-02T00:00:00Z","event":"state-written","task":"T050","node":"P1-N004","session":"session_closer","note":"task_close T050 needs-judgment (P1-N004 waits for D011): which way"}',
      ].join("\n") + "\n",
    );
    const app = appOver(repo);
    const result = await call(app, "open_decisions");
    expect(result.isError).toBeUndefined();
    const byId = new Map(
      (
        result.structuredContent!.decisions as Array<{
          id: string;
          task: string | null;
          session: string | null;
        }>
      ).map((d) => [d.id, d]),
    );
    expect(byId.get("D010")).toMatchObject({
      task: "T040",
      session: "session_opener",
    });
    expect(byId.get("D011")).toMatchObject({
      task: "T050",
      session: "session_closer",
    });
    expect(byId.get("D012")).toMatchObject({ task: null, session: null });
  });
});

describe("node_update", () => {
  it("moves a node in one commit that carries the state file, both renderings and a journal event", async () => {
    const repo = repoWith(sampleState());
    const app = appOver(repo);
    const result = await call(app, "node_update", {
      nodeId: "P1-N006",
      stage: "executing",
      reason: "work started",
      session: "test-session",
    });
    expect(result.isError).toBeUndefined();
    const content = result.structuredContent!;
    expect(content.committed).toBe(true);
    expect(content.parentSha).toBe(SHA_A);
    expect(content.changes).toEqual(["stage specified -> executing"]);

    expect(repo.commits).toHaveLength(1);
    const commit = repo.commits[0]!;
    expect(commit.message).toBe(
      "P1-N006: work started (no task: the owner's instruction)",
    );
    expect([...commit.files.keys()].sort()).toEqual([
      "docs/backlog.md",
      "docs/plan-register.md",
      "docs/plan.md",
      journalPathFor(NOW),
      "orchestration/state.json",
    ]);
    expect(repo.heads.get("main")).toBe(content.sha);
    expect(stateAtHead(repo).nodes.find((n) => n.id === "P1-N006")!.stage).toBe(
      "executing",
    );
    expect(commit.files.get("docs/plan-register.md")).toContain(
      "- P1-N006 [executing] The part that is ready",
    );
    const journal = commit.files.get(journalPathFor(NOW))!.trim().split("\n");
    expect(journal).toHaveLength(2);
    expect(JSON.parse(journal[1]!)).toMatchObject({
      event: "state-written",
      node: "P1-N006",
      session: "test-session",
      ref: SHA_A,
      note: expect.stringContaining(
        "node_update P1-N006: stage specified -> executing",
      ),
    });
  });

  it("dates a node moved to done, lifts a hold, and changes start, outcome and dependencies", async () => {
    const repo = repoWith(sampleState());
    const app = appOver(repo);
    const done = await call(app, "node_update", {
      nodeId: "P1-N004",
      stage: "done",
      reason: "finished",
    });
    expect(done.isError).toBeUndefined();
    const n4 = stateAtHead(repo).nodes.find((n) => n.id === "P1-N004")!;
    expect(n4.done).toBe("2026-10-30");

    const lifted = await call(app, "node_update", {
      nodeId: "P1-N003",
      hold: null,
      start: "approve",
      outcome: "A new outcome sentence.",
      after: ["P1-N002"],
      reason: "the owner reviewed the plan",
    });
    expect(lifted.structuredContent!.changes).toEqual([
      "hold lifted",
      "start approve",
      "outcome",
      "after P1-N002",
    ]);
    const n3 = stateAtHead(repo).nodes.find((n) => n.id === "P1-N003")!;
    expect(n3.hold).toBeNull();
    expect(n3.start).toBe("approve");
    expect(n3.after).toEqual(["P1-N002"]);
  });

  it("sets and clears a node's repository, which task_next then filters candidates by", async () => {
    const repo = repoWith(sampleState());
    const app = appOver(repo);
    const set = await call(app, "node_update", {
      nodeId: "P1-N006",
      repository: "majodali/project-orchestrator-service",
      reason: "its work moved there",
    });
    expect(set.structuredContent!.changes).toEqual([
      "repository majodali/project-orchestrator-service",
    ]);
    expect(
      stateAtHead(repo).nodes.find((n) => n.id === "P1-N006")!.repository,
    ).toBe("majodali/project-orchestrator-service");

    const there = await call(app, "task_next", {
      role: "implementer",
      repository: "majodali/project-orchestrator-service",
    });
    const thereBrief = there.structuredContent!.next as {
      node: { id: string };
    } | null;
    expect(thereBrief?.node.id).toBe("P1-N006");

    const elsewhere = await call(app, "task_next", {
      role: "implementer",
      repository: "majodali/project-orchestrator",
    });
    expect(elsewhere.structuredContent!.next).toBeNull();

    const cleared = await call(app, "node_update", {
      nodeId: "P1-N006",
      repository: null,
      reason: "its work moved back",
    });
    expect(cleared.structuredContent!.changes).toEqual(["repository none"]);
    expect(
      stateAtHead(repo).nodes.find((n) => n.id === "P1-N006")!.repository,
    ).toBeNull();
  });

  it("refuses a change that violates an invariant, and commits nothing", async () => {
    const repo = repoWith(sampleState());
    const app = appOver(repo);
    // A child cannot be executing under a parent that is only planned.
    const result = await call(app, "node_update", {
      nodeId: "P1-N001",
      stage: "planned",
      reason: "oops",
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("refused");
    expect(result.content[0]!.text).toContain("violation 3");
    expect(repo.commits).toHaveLength(0);

    const unknown = await call(app, "node_update", {
      nodeId: "P9-N999",
      stage: "done",
      reason: "oops",
    });
    expect(unknown.isError).toBe(true);
    expect(unknown.content[0]!.text).toBe("no node P9-N999");

    const nothing = await call(app, "node_update", {
      nodeId: "P1-N002",
      reason: "nothing",
    });
    expect(nothing.isError).toBe(true);
    expect(nothing.content[0]!.text).toContain("nothing to change");
  });

  it("sets and clears a node's estimateMinutes (P2-N271): advisory, not part of its scope", async () => {
    const repo = repoWith(sampleState());
    const app = appOver(repo);
    const set = await call(app, "node_update", {
      nodeId: "P1-N006",
      estimateMinutes: 45,
      reason: "sized the work",
    });
    expect(set.isError).toBeUndefined();
    expect(set.structuredContent!.changes).toEqual(["estimateMinutes 45"]);
    expect(
      stateAtHead(repo).nodes.find((n) => n.id === "P1-N006")!.estimateMinutes,
    ).toBe(45);

    const cleared = await call(app, "node_update", {
      nodeId: "P1-N006",
      estimateMinutes: null,
      reason: "cleared it",
    });
    expect(cleared.structuredContent!.changes).toEqual([
      "estimateMinutes cleared",
    ]);
    expect(
      stateAtHead(repo).nodes.find((n) => n.id === "P1-N006")!.estimateMinutes,
    ).toBeUndefined();
  });
});

describe("tasks and decisions", () => {
  it("answers, on task_open, the closed decisions on the node and its ancestors, and every standing decision wherever it arose", async () => {
    const state = sampleState();
    state.decisions.push(
      {
        id: "D020",
        node: "P1-N001",
        question: "Which runtime?",
        options: ["node"],
        default: "node",
        chosen: "node",
        decided: "2026-10-01",
        rationale: null,
        standing: false,
        source: null,
      },
      {
        id: "D021",
        node: null,
        question: "Which licence?",
        options: [],
        default: "MIT",
        chosen: "MIT",
        decided: "2026-10-01",
        rationale: null,
        standing: true,
        source: null,
      },
      {
        id: "D022",
        node: null,
        question: "A one-off project decision",
        options: [],
        default: "yes",
        chosen: "yes",
        decided: "2026-10-01",
        rationale: null,
        standing: false,
        source: null,
      },
    );
    const opened = await call(appOver(repoWith(state)), "task_open", {
      nodeId: "P1-N006",
      step: "execute",
    });
    expect(opened.isError).toBeUndefined();
    expect(
      (opened.structuredContent!.decisions as Array<{ id: string }>).map(
        (d) => d.id,
      ),
    ).toEqual(["D020"]);
    // RU-001 is standing and sits on another node; D021 on none. The
    // one-off project decision D022 is not a precedent.
    const standing = opened.structuredContent!.standing as Array<
      Record<string, unknown>
    >;
    expect(standing.map((d) => d.id)).toEqual(["RU-001", "D021"]);
    expect(Object.keys(standing[1]!).sort()).toEqual([
      "chosen",
      "id",
      "question",
      "source",
    ]);
  });

  it("opens and closes a task with the next identifier, one commit each", async () => {
    const repo = repoWith(sampleState());
    const app = appOver(repo);
    const opened = await call(app, "task_open", {
      nodeId: "P1-N006",
      step: "execute",
      role: "implementer",
      summary: "Build it.",
    });
    expect(opened.isError).toBeUndefined();
    expect(opened.structuredContent!.taskId).toBe("T004");

    const again = await call(app, "task_open", {
      nodeId: "P1-N006",
      step: "execute",
    });
    expect(again.isError).toBe(true);
    expect(again.content[0]!.text).toContain("task T004 is open on it");

    const closed = await call(app, "task_close", {
      taskId: "T004",
      status: "closed",
      summary: "Built it.",
      pr: "majodali/project-orchestrator-service#99",
      tokensIn: 1000,
      tokensOut: 200,
    });
    expect(closed.isError).toBeUndefined();
    const t = stateAtHead(repo).tasks.find((x) => x.id === "T004")!;
    expect(t).toMatchObject({
      status: "closed",
      pr: "majodali/project-orchestrator-service#99",
      tokens: { in: 1000, out: 200 },
    });
    expect(t.closed).toBe("2026-10-30T12:00:00Z");
    expect(repo.commits).toHaveLength(2);

    const twice = await call(app, "task_close", {
      taskId: "T004",
      status: "closed",
      summary: "again",
    });
    expect(twice.isError).toBe(true);
    expect(twice.content[0]!.text).toContain("not open");
  });

  it("opens a decision on a node or the project, and closes it with the answer", async () => {
    const repo = repoWith(sampleState());
    const app = appOver(repo);
    const opened = await call(app, "decision_open", {
      nodeId: null,
      question: "Which way?",
      default: "left",
      options: ["left", "right"],
    });
    expect(opened.structuredContent!.decisionId).toBe("D003");
    const closed = await call(app, "decision_close", {
      decisionId: "D003",
      chosen: "right",
      rationale: "the owner said so",
    });
    expect(closed.isError).toBeUndefined();
    const d = stateAtHead(repo).decisions.find((x) => x.id === "D003")!;
    expect(d).toMatchObject({
      chosen: "right",
      decided: "2026-10-30",
      rationale: "the owner said so",
      node: null,
    });

    const unknownNode = await call(app, "decision_open", {
      nodeId: "P9-N999",
      question: "?",
      default: "x",
    });
    expect(unknownNode.isError).toBe(true);
    const closedAgain = await call(app, "decision_close", {
      decisionId: "D003",
      chosen: "left",
    });
    expect(closedAgain.content[0]!.text).toContain("already closed");
  });

  it("records a decision's own summary, for the node panel's open-decisions list (P5-N051)", async () => {
    const repo = repoWith(sampleState());
    const app = appOver(repo);
    const withSummary = await call(app, "decision_open", {
      nodeId: null,
      question: "A long question the panel should not show in full?",
      summary: "The short version.",
      default: "yes",
    });
    expect(withSummary.isError).toBeUndefined();
    const idWithSummary = withSummary.structuredContent!.decisionId as string;
    expect(
      stateAtHead(repo).decisions.find((d) => d.id === idWithSummary),
    ).toMatchObject({ summary: "The short version." });

    const withoutSummary = await call(app, "decision_open", {
      nodeId: null,
      question: "A question with no summary at all?",
      default: "yes",
    });
    const idWithoutSummary = withoutSummary.structuredContent!
      .decisionId as string;
    expect(
      stateAtHead(repo).decisions.find((d) => d.id === idWithoutSummary),
    ).not.toHaveProperty("summary");

    const tooLong = await call(app, "decision_open", {
      nodeId: null,
      question: "Another question?",
      summary: "x".repeat(201),
      default: "yes",
    });
    expect(tooLong.isError).toBe(true);
  });

  it("records who answered, and the owner's words only when the close rests on them (P5-N008)", async () => {
    const repo = repoWith(sampleState());
    const app = appOver(repo);
    const opened = await call(app, "decision_open", {
      nodeId: null,
      question: "A or B?",
      default: "A",
      options: ["A", "B"],
      task: "T002",
    });
    const withWords = opened.structuredContent!.decisionId as string;
    await call(app, "decision_close", {
      decisionId: withWords,
      chosen: "A, in a wider form",
      session: "session_attached",
      ownerInstruction: "go with A, but word it more broadly",
    });
    const d1 = stateAtHead(repo).decisions.find((x) => x.id === withWords)!;
    expect(d1.answeredBy).toBe("session_attached");
    expect(d1.ownerWords).toBe("go with A, but word it more broadly");

    const openedAgain = await call(app, "decision_open", {
      nodeId: null,
      question: "A or B, again?",
      default: "A",
      options: ["A", "B"],
      task: "T002",
    });
    const withoutWords = openedAgain.structuredContent!.decisionId as string;
    await call(app, "decision_close", {
      decisionId: withoutWords,
      chosen: "A",
      session: "session_attached",
      task: "T002",
    });
    const d2 = stateAtHead(repo).decisions.find((x) => x.id === withoutWords)!;
    expect(d2.answeredBy).toBe("session_attached");
    expect(d2.ownerWords).toBeNull();
  });

  it("replaces a closed decision: node and question inherited, the link set only when the new one closes (P2-N129)", async () => {
    const repo = repoWith(sampleState());
    const app = appOver(repo);
    const original = await call(app, "decision_open", {
      nodeId: "P1-N003",
      question: "Which way?",
      default: "left",
    });
    const oldId = original.structuredContent!.decisionId as string;
    await call(app, "decision_close", {
      decisionId: oldId,
      chosen: "left",
    });

    const replacement = await call(app, "decision_open", {
      default: "right, after all",
      replaces: oldId,
    });
    expect(replacement.isError).toBeUndefined();
    const newId = replacement.structuredContent!.decisionId as string;
    const afterOpen = stateAtHead(repo).decisions.find((x) => x.id === newId)!;
    // Inherited from the old decision, and not yet linked back to it.
    expect(afterOpen).toMatchObject({
      node: "P1-N003",
      question: "Which way?",
      replaces: oldId,
    });
    expect(
      stateAtHead(repo).decisions.find((x) => x.id === oldId)!.replacedBy,
    ).toBeNull();

    await call(app, "decision_close", {
      decisionId: newId,
      chosen: "right, after all",
    });
    const old = stateAtHead(repo).decisions.find((x) => x.id === oldId)!;
    const replaced = stateAtHead(repo).decisions.find((x) => x.id === newId)!;
    expect(old.replacedBy).toBe(newId);
    // Neither the old decision's own answer, date or rationale moved.
    expect(old).toMatchObject({ chosen: "left", question: "Which way?" });
    expect(replaced).toMatchObject({
      chosen: "right, after all",
      replaces: oldId,
    });
  });

  it("refuses to replace an open decision, or a decision already replaced", async () => {
    const repo = repoWith(sampleState());
    const app = appOver(repo);
    const open = await call(app, "decision_open", {
      nodeId: null,
      question: "Still open?",
      default: "yes",
    });
    const openId = open.structuredContent!.decisionId as string;
    const refusedOpen = await call(app, "decision_open", {
      default: "no",
      replaces: openId,
    });
    expect(refusedOpen.isError).toBe(true);
    expect(refusedOpen.content[0]!.text).toContain("is open");

    const closed = await call(app, "decision_open", {
      nodeId: null,
      question: "Closed, then replaced twice?",
      default: "A",
    });
    const closedId = closed.structuredContent!.decisionId as string;
    await call(app, "decision_close", { decisionId: closedId, chosen: "A" });
    const firstReplacement = await call(app, "decision_open", {
      default: "B",
      replaces: closedId,
    });
    const firstId = firstReplacement.structuredContent!.decisionId as string;
    await call(app, "decision_close", { decisionId: firstId, chosen: "B" });

    const secondReplacement = await call(app, "decision_open", {
      default: "C",
      replaces: closedId,
    });
    expect(secondReplacement.isError).toBe(true);
    expect(secondReplacement.content[0]!.text).toContain(
      `already replaced by ${firstId}`,
    );
  });

  it("refuses the second close when two decisions were opened to replace the same one before either closed", async () => {
    const repo = repoWith(sampleState());
    const app = appOver(repo);
    const closed = await call(app, "decision_open", {
      nodeId: null,
      question: "Replaced by a race?",
      default: "A",
    });
    const closedId = closed.structuredContent!.decisionId as string;
    await call(app, "decision_close", { decisionId: closedId, chosen: "A" });

    // Both opened while the old decision is not yet replaced: neither
    // open is refused.
    const first = await call(app, "decision_open", {
      default: "B",
      replaces: closedId,
    });
    const firstId = first.structuredContent!.decisionId as string;
    const second = await call(app, "decision_open", {
      default: "C",
      replaces: closedId,
    });
    const secondId = second.structuredContent!.decisionId as string;
    expect(second.isError).toBeUndefined();

    await call(app, "decision_close", { decisionId: firstId, chosen: "B" });

    const secondClose = await call(app, "decision_close", {
      decisionId: secondId,
      chosen: "C",
    });
    expect(secondClose.isError).toBe(true);
    expect(secondClose.content[0]!.text).toContain(
      `already replaced by ${firstId}`,
    );

    // Refused cleanly: the old decision still points at the first
    // replacement only, and the second stays open, not wedged in an
    // invalid state.
    const old = stateAtHead(repo).decisions.find((x) => x.id === closedId)!;
    expect(old.replacedBy).toBe(firstId);
    const secondDecision = stateAtHead(repo).decisions.find(
      (x) => x.id === secondId,
    )!;
    expect(secondDecision.chosen).toBeNull();
  });
});

describe("task_progress (P2-N271)", () => {
  async function openTask(app: ReturnType<typeof createApp>): Promise<string> {
    const opened = await call(app, "task_open", {
      nodeId: "P1-N006",
      step: "execute",
      session: "session_the_worker",
    });
    expect(opened.isError).toBeUndefined();
    return opened.structuredContent!.taskId as string;
  }

  it("records a report, committing a state-written line naming the task", async () => {
    const repo = repoWith(sampleState());
    const app = appOver(repo);
    const taskId = await openTask(app);
    const before = repo.commits.length;

    const result = await call(app, "task_progress", {
      taskId,
      session: "session_the_worker",
      note: "Reading the schema before touching it.",
    });
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toMatchObject({
      task: taskId,
      recorded: true,
      note: "Reading the schema before touching it.",
      etaAt: null,
    });
    expect((result.structuredContent!.deadline as { from: string }).from).toBe(
      "cap",
    );
    expect(repo.commits).toHaveLength(before + 1);
    const t = stateAtHead(repo).tasks.find((x) => x.id === taskId)!;
    expect(t.lastUpdate).toMatchObject({
      note: "Reading the schema before touching it.",
      etaAt: null,
    });
    const journal = repo.files
      .get(repo.heads.get("main")!)!
      .get(journalPathFor(NOW))!;
    expect(journal).toContain(`task_progress ${taskId}`);
  });

  it("is a no-op within minReportMinutes of the last report, and commits nothing", async () => {
    const repo = repoWith(sampleState());
    const app = appOver(repo);
    const taskId = await openTask(app);
    const first = await call(app, "task_progress", {
      taskId,
      session: "session_the_worker",
      note: "Starting.",
    });
    expect(first.structuredContent!.recorded).toBe(true);
    const before = repo.commits.length;

    const second = await call(app, "task_progress", {
      taskId,
      session: "session_the_worker",
      note: "Still starting.",
    });
    expect(second.isError).toBeUndefined();
    expect(second.structuredContent).toMatchObject({
      recorded: false,
      note: "Starting.",
    });
    expect(second.structuredContent!.nextReportAt).toBeDefined();
    expect(repo.commits).toHaveLength(before);
  });

  it("refuses a report on a task that does not exist", async () => {
    const repo = repoWith(sampleState());
    const app = appOver(repo);
    const result = await call(app, "task_progress", {
      taskId: "T999",
      session: "session_the_worker",
      note: "Working.",
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toBe("no task T999");
  });

  it("refuses a report on a task that is not open, naming its status", async () => {
    const repo = repoWith(sampleState());
    const app = appOver(repo);
    // T001 in sampleState is already closed.
    const result = await call(app, "task_progress", {
      taskId: "T001",
      session: "session_the_worker",
      note: "Working.",
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("is closed, not open");
  });

  it("refuses a report from a session that is not the task's own, naming both", async () => {
    const repo = repoWith(sampleState());
    const app = appOver(repo);
    const taskId = await openTask(app);
    const result = await call(app, "task_progress", {
      taskId,
      session: "someone_else",
      note: "Working.",
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("session_the_worker");
    expect(result.content[0]!.text).toContain("someone_else");
  });
});

describe("task_close: showcase (P5-N056)", () => {
  const SHOWCASE_PR = "majodali/project-orchestrator-service#99";
  const SHOWCASE_SHA = "e".repeat(40);

  function appOverShowcase(
    repo: FakeRepository,
    showcaseFiles: FakeShowcaseFiles,
  ) {
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });
    return createApp({
      state: {
        store,
        now: () => NOW,
        pullRequests: new FakePullRequests(),
        showcaseFiles,
      },
    });
  }

  async function openExecute(
    app: ReturnType<typeof createApp>,
  ): Promise<string> {
    const opened = await call(app, "task_open", {
      nodeId: "P1-N006",
      step: "execute",
      role: "implementer",
      summary: "Build it.",
    });
    expect(opened.isError).toBeUndefined();
    return opened.structuredContent!.taskId as string;
  }

  it("records a list and a report, each read from the pull request's tree at its head", async () => {
    const repo = repoWith(sampleState());
    const showcaseFiles = new FakeShowcaseFiles();
    showcaseFiles.set(
      "majodali",
      "project-orchestrator-service",
      SHOWCASE_SHA,
      "docs/plans/p5-n050/layout.png",
      "a picture",
    );
    showcaseFiles.set(
      "majodali",
      "project-orchestrator-service",
      SHOWCASE_SHA,
      "docs/plans/p5-n050/report.html",
      "<p>a report</p>",
    );
    const app = appOverShowcase(repo, showcaseFiles);
    const taskId = await openExecute(app);
    const closed = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Built it, with a showcase.",
      pr: SHOWCASE_PR,
      showcase: [
        { title: "Layout", path: "docs/plans/p5-n050/layout.png" },
        {
          title: "Report",
          path: "docs/plans/p5-n050/report.html",
          report: true,
        },
      ],
    });
    expect(closed.isError).toBeUndefined();
    const t = stateAtHead(repo).tasks.find((x) => x.id === taskId)!;
    expect(t.showcase).toEqual([
      { title: "Layout", path: "docs/plans/p5-n050/layout.png" },
      {
        title: "Report",
        path: "docs/plans/p5-n050/report.html",
        report: true,
      },
    ]);
    expect(
      showcaseFiles.statCalls.map((c) => `${c.owner}/${c.repo}:${c.path}`),
    ).toEqual([
      "majodali/project-orchestrator-service:docs/plans/p5-n050/layout.png",
      "majodali/project-orchestrator-service:docs/plans/p5-n050/report.html",
    ]);
  });

  it("refuses a showcase path that is absolute", async () => {
    const repo = repoWith(sampleState());
    const app = appOverShowcase(repo, new FakeShowcaseFiles());
    const taskId = await openExecute(app);
    const closed = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Built it.",
      pr: SHOWCASE_PR,
      showcase: [{ title: "Bad", path: "/etc/passwd" }],
    });
    expect(closed.isError).toBe(true);
    expect(closed.content[0]!.text).toContain("must not be absolute");
    expect(stateAtHead(repo).tasks.find((x) => x.id === taskId)!.status).toBe(
      "open",
    );
  });

  it("refuses a showcase path that leaves the repository", async () => {
    const repo = repoWith(sampleState());
    const app = appOverShowcase(repo, new FakeShowcaseFiles());
    const taskId = await openExecute(app);
    const closed = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Built it.",
      pr: SHOWCASE_PR,
      showcase: [{ title: "Bad", path: "../../etc/passwd" }],
    });
    expect(closed.isError).toBe(true);
    expect(closed.content[0]!.text).toContain("must not leave the repository");
  });

  it("refuses more than one showcase entry marked report", async () => {
    const repo = repoWith(sampleState());
    const app = appOverShowcase(repo, new FakeShowcaseFiles());
    const taskId = await openExecute(app);
    const closed = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Built it.",
      pr: SHOWCASE_PR,
      showcase: [
        { title: "A", path: "a.png", report: true },
        { title: "B", path: "b.png", report: true },
      ],
    });
    expect(closed.isError).toBe(true);
    expect(closed.content[0]!.text).toContain(
      "at most one showcase entry is the report",
    );
  });

  it("refuses more than twelve showcase entries", async () => {
    const repo = repoWith(sampleState());
    const app = appOverShowcase(repo, new FakeShowcaseFiles());
    const taskId = await openExecute(app);
    const showcase = Array.from({ length: 13 }, (_, i) => ({
      title: `Entry ${i}`,
      path: `e${i}.png`,
    }));
    const closed = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Built it.",
      pr: SHOWCASE_PR,
      showcase,
    });
    expect(closed.isError).toBe(true);
  });

  it("refuses a showcase path that is not in the pull request's tree at its head", async () => {
    const repo = repoWith(sampleState());
    const app = appOverShowcase(repo, new FakeShowcaseFiles());
    const taskId = await openExecute(app);
    const closed = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Built it.",
      pr: SHOWCASE_PR,
      showcase: [{ title: "Missing", path: "no/such/file.png" }],
    });
    expect(closed.isError).toBe(true);
    expect(closed.content[0]!.text).toContain(
      "is not in majodali/project-orchestrator-service#99's tree at its head",
    );
    expect(stateAtHead(repo).tasks.find((x) => x.id === taskId)!.status).toBe(
      "open",
    );
  });

  it("refuses a showcase with no pull request to read it from", async () => {
    const repo = repoWith(sampleState());
    const app = appOverShowcase(repo, new FakeShowcaseFiles());
    const taskId = await openExecute(app);
    const closed = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Built it.",
      showcase: [{ title: "Orphan", path: "a.png" }],
    });
    expect(closed.isError).toBe(true);
    expect(closed.content[0]!.text).toContain(
      "a showcase needs a pull request",
    );
  });
});

describe("task_close: findings (P6-N011, child A, criterion 7)", () => {
  function findingsState(): State {
    return {
      schema: 0,
      project: "majodali/project-orchestrator",
      nodes: [
        node({ id: "P1-N001", title: "The root node", stage: "broken-down" }),
        node({
          id: "P1-N002",
          title: "The executing node",
          stage: "specified",
          parent: "P1-N001",
        }),
        node({
          id: "P1-N003",
          title: "The verifying node",
          stage: "verifying",
          parent: "P1-N001",
        }),
        node({
          id: "P1-N004",
          title: "Verification of The verifying node",
          kind: "check",
          stage: "specified",
          parent: "P1-N003",
          outcome: "P1-N003 is verified against its outcome.",
        }),
      ],
      tasks: [],
      decisions: [],
    };
  }

  it("records findings on a verify close, each a kind and one line, and counts a close with none as none", async () => {
    const repo = repoWith(findingsState());
    const app = appOver(repo);
    const opened = await call(app, "task_open", {
      nodeId: "P1-N004",
      step: "verify",
    });
    expect(opened.isError).toBeFalsy();
    const taskId = opened.structuredContent!.taskId as string;
    const closed = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Verified.",
      report: "Checked every criterion by hand.",
      findings: [
        { kind: "defect", text: "A bug." },
        { kind: "process", text: "A process gap." },
      ],
    });
    expect(closed.isError).toBeUndefined();
    const t = stateAtHead(repo).tasks.find((x) => x.id === taskId)!;
    expect(t.findings).toEqual([
      { kind: "defect", text: "A bug." },
      { kind: "process", text: "A process gap." },
    ]);
  });

  it("refuses a finding kind outside the project's set, naming the kind and the set; nothing is committed", async () => {
    const repo = repoWith(findingsState());
    const app = appOver(repo);
    const opened = await call(app, "task_open", {
      nodeId: "P1-N004",
      step: "verify",
    });
    const taskId = opened.structuredContent!.taskId as string;
    const closed = await call(app, "task_close", {
      taskId,
      status: "blocked",
      summary: "One criterion unmet.",
      report: "One criterion is unmet.",
      findings: [{ kind: "not-a-real-kind", text: "Something." }],
    });
    expect(closed.isError).toBe(true);
    expect(closed.content[0]!.text).toContain("not-a-real-kind");
    expect(closed.content[0]!.text).toContain("defect");
    expect(stateAtHead(repo).tasks.find((x) => x.id === taskId)!.status).toBe(
      "open",
    );
  });

  it("refuses findings on any step but verify, naming the step", async () => {
    const repo = repoWith(findingsState());
    const app = appOver(repo);
    const opened = await call(app, "task_open", {
      nodeId: "P1-N002",
      step: "execute",
      role: "implementer",
      summary: "Build it.",
    });
    expect(opened.isError).toBeFalsy();
    const taskId = opened.structuredContent!.taskId as string;
    const closed = await call(app, "task_close", {
      taskId,
      status: "needs-judgment",
      summary: "Cannot continue.",
      findings: [{ kind: "defect", text: "A bug." }],
      asks: [{ question: "What now?", default: "Keep going" }],
    });
    expect(closed.isError).toBe(true);
    expect(closed.content[0]!.text).toContain("execute");
  });

  it("refuses more than 20 findings", async () => {
    const repo = repoWith(findingsState());
    const app = appOver(repo);
    const opened = await call(app, "task_open", {
      nodeId: "P1-N004",
      step: "verify",
    });
    const taskId = opened.structuredContent!.taskId as string;
    const findings = Array.from({ length: 21 }, (_, i) => ({
      kind: "defect",
      text: `Bug ${i}.`,
    }));
    const closed = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Verified.",
      findings,
    });
    expect(closed.isError).toBe(true);
    expect(stateAtHead(repo).tasks.find((x) => x.id === taskId)!.status).toBe(
      "open",
    );
  });

  it("refuses a finding line over 200 characters", async () => {
    const repo = repoWith(findingsState());
    const app = appOver(repo);
    const opened = await call(app, "task_open", {
      nodeId: "P1-N004",
      step: "verify",
    });
    const taskId = opened.structuredContent!.taskId as string;
    const closed = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Verified.",
      findings: [{ kind: "defect", text: "x".repeat(201) }],
    });
    expect(closed.isError).toBe(true);
    expect(stateAtHead(repo).tasks.find((x) => x.id === taskId)!.status).toBe(
      "open",
    );
  });
});

describe("the store", () => {
  it("retries once when the branch moved, then exhausts its attempts once it keeps moving", async () => {
    const repo = repoWith(sampleState());
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
      wait: async () => {},
    });
    // Someone else commits between the read and the write, once.
    let moved = false;
    const original = repo.commitFiles.bind(repo);
    repo.commitFiles = async (request) => {
      if (!moved) {
        moved = true;
        await original({
          branch: "main",
          expectedHeadSha: request.expectedHeadSha,
          message: "someone else",
          files: new Map([["orchestration/journal.jsonl", "{}\n"]]),
        });
      }
      return original(request);
    };
    const result = await store.write("a write", (state) => {
      state.nodes[1]!.note = "touched";
      return { task: null, node: "P1-N002", session: null, note: "touched" };
    });
    expect(result.parentSha).not.toBe(SHA_A);
    expect(repo.commits).toHaveLength(2);
    expect(repo.commits[1]!.message).toBe("a write");

    // Moving every time spends every attempt (P2-N176, criterion 2).
    let movedAgain = 0;
    repo.commitFiles = async (request) => {
      movedAgain += 1;
      await original({
        branch: "main",
        expectedHeadSha: request.expectedHeadSha,
        message: "someone else again",
        files: new Map([["orchestration/journal.jsonl", "{}\n"]]),
      });
      return original(request);
    };
    await expect(
      store.write("another", (state) => {
        state.nodes[1]!.note = "again";
        return { task: null, node: null, session: null, note: "again" };
      }),
    ).rejects.toBeInstanceOf(WriteAttemptsExhaustedError);
    // Still an ordinary `GitConflictError` to every existing caller
    // that matches on that type alone (describeError, the view's
    // writeFailed).
    expect(movedAgain).toBe(MAX_CONFLICT_RETRIES);
  });

  it("commits a write to a different node after a conflict, carrying the other write's own change forward (P2-N176, criterion 1)", async () => {
    const repo = repoWith(sampleState());
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
      wait: async () => {},
    });
    // A session writing P1-N006's note lands between this write's read
    // and its own commit, once.
    let moved = false;
    const original = repo.commitFiles.bind(repo);
    repo.commitFiles = async (request) => {
      if (!moved) {
        moved = true;
        const read = await repo.readFileAtSha(
          request.expectedHeadSha,
          "orchestration/state.json",
        );
        const otherState = JSON.parse(read) as State;
        otherState.nodes.find((n) => n.id === "P1-N006")!.note =
          "touched by another session";
        await original({
          branch: "main",
          expectedHeadSha: request.expectedHeadSha,
          message: "another session's own write",
          files: new Map([["orchestration/state.json", stateJson(otherState)]]),
        });
      }
      return original(request);
    };

    const result = await store.write("my write", (state) => {
      state.nodes.find((n) => n.id === "P1-N004")!.note =
        "touched by this write";
      return { task: null, node: "P1-N004", session: null, note: "touched" };
    });

    const finalText = await repo.readFileAtSha(
      result.sha,
      "orchestration/state.json",
    );
    const final = JSON.parse(finalText) as State;
    expect(final.nodes.find((n) => n.id === "P1-N004")!.note).toBe(
      "touched by this write",
    );
    expect(final.nodes.find((n) => n.id === "P1-N006")!.note).toBe(
      "touched by another session",
    );
  });

  it("refuses on content, not a conflict retry, when a retried write finds its own decision already closed (P2-N176, criterion 2)", async () => {
    const repo = repoWith(sampleState());
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
      wait: async () => {},
    });
    // Someone else closes D001 between this write's read and its own
    // commit, once — the same decision this write is about to close.
    let moved = false;
    let attempts = 0;
    const original = repo.commitFiles.bind(repo);
    repo.commitFiles = async (request) => {
      attempts += 1;
      if (!moved) {
        moved = true;
        const read = await repo.readFileAtSha(
          request.expectedHeadSha,
          "orchestration/state.json",
        );
        const otherState = JSON.parse(read) as State;
        const applied = closeDecision(
          otherState,
          {
            decisionId: "D001",
            chosen: "git",
            session: null,
            answeredBy: "assistant",
          },
          "2026-11-01",
        );
        await original({
          branch: "main",
          expectedHeadSha: request.expectedHeadSha,
          message: "another session closes D001",
          files: new Map([
            ["orchestration/state.json", stateJson(otherState)],
            [
              journalPathFor(NOW),
              `{"ts":"2026-11-01T00:00:00Z","event":"state-written","node":${JSON.stringify(applied.event.node)}}\n`,
            ],
          ]),
        });
      }
      return original(request);
    };

    await expect(
      store.write("close D001 differently", (state) => {
        const applied = closeDecision(
          state,
          {
            decisionId: "D001",
            chosen: "something else",
            session: null,
            answeredBy: "assistant",
          },
          "2026-11-01",
        );
        return applied.event;
      }),
    ).rejects.toThrow("D001 is already closed");
    // One lost compare-and-set; the retry re-reads the new head and
    // finds the real conflict (the decision is already answered) in
    // its own trial, before ever calling `commitFiles` again — never
    // spending the rest of the retry budget on a change that will
    // never apply (P2-N176, criterion 2).
    expect(attempts).toBe(1);
  });

  it("refuses to write when the file at the head does not validate, and surfaces a mutation's own refusal", async () => {
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_A);
    repo.setFile(SHA_A, "orchestration/state.json", "not json");
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });
    await expect(
      store.write("x", () => ({
        task: null,
        node: null,
        session: null,
        note: "x",
      })),
    ).rejects.toThrow(/does not validate/);

    const good = repoWith(sampleState());
    const store2 = new StateStore({
      reader: good,
      writer: good,
      now: () => NOW,
    });
    await expect(
      store2.write("x", () => {
        throw new WriteRefusedError([]);
      }),
    ).rejects.toBeInstanceOf(WriteRefusedError);
    expect(good.commits).toHaveLength(0);
  });
});

describe("project_reset (P2-N196)", () => {
  const RESET_PROJECT = "majodali/project-orchestrator";

  function resetDocument(): string {
    return stateJson({
      schema: 0,
      project: RESET_PROJECT,
      nodes: [
        node({
          id: "P1-N900",
          title: "A freshly reset fixture leaf",
          stage: "specified",
          outcome: "What a reset document puts back.",
        }),
      ],
      tasks: [],
      decisions: [],
    });
  }

  it("refuses when RESETTABLE_PROJECTS is unset, naming it, nothing committed (criterion 10/11)", async () => {
    const repo = repoWith(sampleState());
    const app = appOver(repo);
    const result = await call(app, "project_reset", {
      repository: RESET_PROJECT,
      state: resetDocument(),
      session: "session_reset",
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("RESETTABLE_PROJECTS");
    expect(repo.commits).toHaveLength(0);
  });

  it("refuses a project not on RESETTABLE_PROJECTS, naming it, nothing committed", async () => {
    process.env.RESETTABLE_PROJECTS = "majodali/some-other-project";
    const repo = repoWith(sampleState());
    const app = appOver(repo);
    const result = await call(app, "project_reset", {
      repository: RESET_PROJECT,
      state: resetDocument(),
      session: "session_reset",
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain(RESET_PROJECT);
    expect(repo.commits).toHaveLength(0);
  });

  it("refuses a repository other than this endpoint's own, naming both, nothing committed", async () => {
    process.env.RESETTABLE_PROJECTS = RESET_PROJECT;
    const repo = repoWith(sampleState());
    const app = appOver(repo);
    const result = await call(app, "project_reset", {
      repository: "majodali/a-different-project",
      state: resetDocument(),
      session: "session_reset",
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain(RESET_PROJECT);
    expect(result.content[0]!.text).toContain("majodali/a-different-project");
    expect(repo.commits).toHaveLength(0);
  });

  it("refuses a document that does not validate, naming the findings, nothing committed", async () => {
    process.env.RESETTABLE_PROJECTS = RESET_PROJECT;
    const repo = repoWith(sampleState());
    const app = appOver(repo);
    const result = await call(app, "project_reset", {
      repository: RESET_PROJECT,
      state: "not json",
      session: "session_reset",
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("does not validate");
    expect(repo.commits).toHaveLength(0);
  });

  it("commits the given document over a base state that does not validate, with a fresh current-month journal line (criterion 9)", async () => {
    process.env.RESETTABLE_PROJECTS = RESET_PROJECT;
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_A);
    repo.setFile(SHA_A, "orchestration/state.json", "not json at all");
    const app = appOver(repo);

    const result = await call(app, "project_reset", {
      repository: RESET_PROJECT,
      state: resetDocument(),
      session: "session_reset",
    });

    expect(result.isError).toBeUndefined();
    expect(repo.commits).toHaveLength(1);
    const written = stateAtHead(repo);
    expect(written.nodes[0]!.id).toBe("P1-N900");
    const journalLines = repo.commits[0]!.files.get(journalPathFor(NOW))!
      .trim()
      .split("\n");
    expect(journalLines).toHaveLength(1);
    expect(JSON.parse(journalLines[0]!).session).toBe("session_reset");
  });
});

/** `task_next`'s `firedFor` (P2-N122): the node and step a fired
 * session was fired for, matched on its own session identifier
 * against the journal's `fired-session` lines, answered first while
 * it is on offer.
 *
 * Criterion 13's matched case cannot be proven against the pull
 * request's real preview deployment: the preview's own fixture
 * project, majodali/orchestrator-preview, carries no
 * `orchestration/journal.jsonl` at all, so no `fired-session` line is
 * there to match (D325). D325's default (option B) is taken absent an
 * owner answer: the first test below, exercising the real app over
 * `createApp` with a fake repository, stands as the matched case's
 * evidence instead of a live preview call; `scripts/preview-firedfor-check.sh`
 * proves the unmatched case against the real deployment, where the
 * empty fixture journal is exactly what the check needs. */
describe("task_next: firedFor", () => {
  const SESSION = "session_015Vm2MtBkbHdt6MRTLXRD9J";
  const SESSION_BODY = "015Vm2MtBkbHdt6MRTLXRD9J";

  function firedSessionLine(node: string, step: string, ts: string): string {
    return JSON.stringify({
      ts,
      event: "fired-session",
      node,
      step,
      task: "trig_impl",
      sessionId: `cse_${SESSION_BODY}`,
      sessionUrl: `https://claude.ai/code/${SESSION}`,
    });
  }

  /** `repoWith`, plus one `fired-session` line in the journal, well
   * within the six-hour window of `NOW` (2026-10-30T12:00:00Z). */
  function repoFiredFor(state: State, firedNode: string, step: string) {
    const repo = repoWith(state);
    repo.setFile(
      SHA_A,
      journalPathFor(NOW),
      firedSessionLine(firedNode, step, "2026-10-30T10:00:00Z"),
    );
    return repo;
  }

  it("answers offered, and promotes the fired node and step ahead of tree order, when it is on offer", async () => {
    const state: State = {
      schema: 0,
      project: "majodali/project-orchestrator",
      nodes: [
        node({
          id: "P1-N001",
          title: "First in tree order",
          stage: "specified",
        }),
        node({ id: "P1-N002", title: "Fired for", stage: "specified" }),
      ],
      tasks: [],
      decisions: [],
    };
    const repo = repoFiredFor(state, "P1-N002", "execute");
    const app = appOver(repo);
    const result = await call(app, "task_next", {
      role: "implementer",
      session: SESSION,
    });
    expect(result.isError).toBeUndefined();
    const content = result.structuredContent!;
    expect(content.firedFor).toEqual({
      node: "P1-N002",
      step: "execute",
      firedAt: "2026-10-30T10:00:00Z",
      status: "offered",
    });
    expect((content.next as { node: { id: string } }).node.id).toBe("P1-N002");
    expect(
      (content.candidates as Array<{ id: string }>).map((c) => c.id),
    ).toEqual(["P1-N002", "P1-N001"]);

    // The journal is read exactly once for this call: the current
    // month's file once, and the previous month's once (P2-N133).
    expect(
      repo.readCalls.filter((c) => c.path === journalPathFor(NOW)),
    ).toHaveLength(1);
    expect(
      repo.readCalls.filter((c) => c.path.startsWith("orchestration/journal")),
    ).toHaveLength(2);
  });

  it("answers claimed when an open task holds the node fired for", async () => {
    const repo = repoFiredFor(sampleState(), "P1-N004", "execute");
    const app = appOver(repo);
    const result = await call(app, "task_next", {
      role: "implementer",
      session: SESSION,
    });
    expect(result.structuredContent!.firedFor).toEqual({
      node: "P1-N004",
      step: "execute",
      firedAt: "2026-10-30T10:00:00Z",
      status: "claimed",
      detail: "task T002 is open on it",
    });
    // Not promoted: P1-N006 is still the one candidate offered.
    expect(
      (result.structuredContent!.next as { node: { id: string } }).node.id,
    ).toBe("P1-N006");
  });

  it("answers not-offered naming the step the node offers instead, when fired for the wrong step", async () => {
    const repo = repoFiredFor(sampleState(), "P1-N006", "break down");
    const app = appOver(repo);
    const result = await call(app, "task_next", {
      role: "implementer",
      session: SESSION,
    });
    expect(result.structuredContent!.firedFor).toEqual({
      node: "P1-N006",
      step: "break down",
      firedAt: "2026-10-30T10:00:00Z",
      status: "not-offered",
      detail: "P1-N006 offers execute, not break down",
    });
  });

  it("answers not-offered naming the role that filtered the node", async () => {
    const repo = repoFiredFor(sampleState(), "P1-N006", "execute");
    const app = appOver(repo);
    const result = await call(app, "task_next", {
      role: "reviewer",
      session: SESSION,
    });
    expect(result.structuredContent!.firedFor).toEqual({
      node: "P1-N006",
      step: "execute",
      firedAt: "2026-10-30T10:00:00Z",
      status: "not-offered",
      detail: "P1-N006's step is implementer's, not reviewer's",
    });
  });

  it("answers not-offered naming the repository that filtered the node", async () => {
    const repo = repoFiredFor(sampleState(), "P1-N006", "execute");
    const app = appOver(repo);
    const result = await call(app, "task_next", {
      role: "implementer",
      repository: "majodali/project-orchestrator-service",
      session: SESSION,
    });
    expect(result.structuredContent!.firedFor).toEqual({
      node: "P1-N006",
      step: "execute",
      firedAt: "2026-10-30T10:00:00Z",
      status: "not-offered",
      detail:
        "P1-N006's repository is majodali/project-orchestrator, not majodali/project-orchestrator-service",
    });
  });

  it("omits firedFor, and reads the journal once (for the open task's deadline, not firedFor), for a call that passes no session", async () => {
    const repo = repoFiredFor(sampleState(), "P1-N006", "execute");
    const app = appOver(repo);
    const result = await call(app, "task_next", { role: "implementer" });
    expect(result.structuredContent!.firedFor).toBeUndefined();
    // P2-N271: the deadline rule reads the journal and the settings
    // once, before the stale branch, whenever an open task stands
    // (sampleState's T002) — whether or not the caller's own session
    // parses a body firedFor could match against. One call to
    // `readJournalAt`, which itself reads two calendar-month files.
    expect(
      repo.readCalls.filter((c) => c.path.startsWith("orchestration/journal")),
    ).toHaveLength(2);
  });

  it("omits firedFor, and reads the journal once (for the open task's deadline, not firedFor), for a session that parses no body (a label)", async () => {
    const repo = repoFiredFor(sampleState(), "P1-N006", "execute");
    const app = appOver(repo);
    const result = await call(app, "task_next", {
      role: "implementer",
      session: "scheduled-implementer-P2-N104",
    });
    expect(result.structuredContent!.firedFor).toBeUndefined();
    expect(
      repo.readCalls.filter((c) => c.path.startsWith("orchestration/journal")),
    ).toHaveLength(2);
  });

  it("omits firedFor for a session that matches no fired-session line", async () => {
    const repo = repoFiredFor(sampleState(), "P1-N006", "execute");
    const app = appOver(repo);
    const result = await call(app, "task_next", {
      role: "implementer",
      session: "session_someUnrelatedBody0000",
    });
    expect(result.structuredContent!.firedFor).toBeUndefined();
    expect(
      (result.structuredContent!.next as { node: { id: string } }).node.id,
    ).toBe("P1-N006");
  });
});
