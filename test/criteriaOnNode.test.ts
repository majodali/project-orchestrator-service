import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../src/httpApp.js";
import { checkState } from "../src/model/check.js";
import { migrateCriteriaFromNotes } from "../src/model/criteriaMigration.js";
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
 * Criteria as a field of the node record (node P5-N126, docs/specs/
 * p5-n092-criterion-status.md, child A): the schema and invariant 19
 * (bounds and uniqueness), `scopeOf` is loop.test.ts's own, the
 * planning close and `node_add`/`node_update`, and the
 * `criteria_from_notes` migration. The panel's reading of the field
 * is test/viewNodePanel.test.ts's; the rule that reads a note is
 * test/criteria.test.ts's.
 */

function plan(): State {
  return {
    schema: 0,
    project: "majodali/project-orchestrator",
    nodes: [
      node({ id: "P1-N001", title: "A line of work", stage: "broken-down" }),
      node({
        id: "P1-N002",
        title: "A node offering plan",
        stage: "identified",
        parent: "P1-N001",
      }),
      node({
        id: "P1-N003",
        title: "A node offering specify",
        stage: "planned",
        parent: "P1-N001",
      }),
      node({
        id: "P1-N004",
        title: "A node offering execute",
        stage: "specified",
        parent: "P1-N001",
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

const GUARDED = new Set(["node_update", "node_add", "node_remove"]);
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
  delete process.env.MCP_PROJECT;
});

describe("the field's bounds (The field)", () => {
  it("accepts a node with exactly 20 criteria entries", () => {
    const criteria = Array.from({ length: 20 }, (_, i) => ({
      id: String(i + 1),
      text: `Item ${i + 1}.`,
    }));
    const state: State = {
      ...plan(),
      nodes: plan().nodes.map((n) =>
        n.id === "P1-N004" ? { ...n, criteria } : n,
      ),
    };
    const { findings } = checkState(state);
    expect(findings.filter((f) => f.severity === "violation")).toHaveLength(0);
  });

  it("refuses a node with 21 criteria entries at the schema", () => {
    const criteria = Array.from({ length: 21 }, (_, i) => ({
      id: String(i + 1),
      text: `Item ${i + 1}.`,
    }));
    const state = {
      ...plan(),
      nodes: plan().nodes.map((n) =>
        n.id === "P1-N004" ? { ...n, criteria } : n,
      ),
    };
    const { state: parsed, findings } = checkState(state);
    expect(parsed).toBeNull();
    expect(findings.some((f) => f.severity === "violation")).toBe(true);
  });

  it("accepts an 8-character id and a 2000-character text", () => {
    const state: State = {
      ...plan(),
      nodes: plan().nodes.map((n) =>
        n.id === "P1-N004"
          ? {
              ...n,
              criteria: [{ id: "12345678", text: "x".repeat(2000) }],
            }
          : n,
      ),
    };
    const { state: parsed, findings } = checkState(state);
    expect(parsed).not.toBeNull();
    expect(findings.filter((f) => f.severity === "violation")).toHaveLength(0);
  });

  it("refuses a 9-character id and a 2001-character text at the schema", () => {
    const tooLongId = {
      ...plan(),
      nodes: plan().nodes.map((n) =>
        n.id === "P1-N004"
          ? { ...n, criteria: [{ id: "123456789", text: "x" }] }
          : n,
      ),
    };
    expect(checkState(tooLongId).state).toBeNull();
    const tooLongText = {
      ...plan(),
      nodes: plan().nodes.map((n) =>
        n.id === "P1-N004"
          ? { ...n, criteria: [{ id: "1", text: "x".repeat(2001) }] }
          : n,
      ),
    };
    expect(checkState(tooLongText).state).toBeNull();
  });

  it("validates with no criteria key at all, and nothing migrates", () => {
    const { state: parsed, findings } = checkState(plan());
    expect(parsed).not.toBeNull();
    expect(
      parsed!.nodes.find((n) => n.id === "P1-N004")!.criteria,
    ).toBeUndefined();
    expect(findings.filter((f) => f.severity === "violation")).toHaveLength(0);
  });
});

describe("invariant 19: a node whose criteria repeat an id, naming the node", () => {
  it("finds a node with a repeated criterion id", () => {
    const state: State = {
      ...plan(),
      nodes: plan().nodes.map((n) =>
        n.id === "P1-N004"
          ? {
              ...n,
              criteria: [
                { id: "1", text: "First." },
                { id: "1", text: "Repeated." },
              ],
            }
          : n,
      ),
    };
    const findings = checkState(state).findings.filter(
      (f) => f.severity === "violation",
    );
    expect(
      findings.some((f) => f.invariant === 19 && f.subject === "P1-N004"),
    ).toBe(true);
  });

  it("passes with no repeated id", () => {
    const state: State = {
      ...plan(),
      nodes: plan().nodes.map((n) =>
        n.id === "P1-N004"
          ? {
              ...n,
              criteria: [
                { id: "1", text: "First." },
                { id: "2", text: "Second." },
              ],
            }
          : n,
      ),
    };
    const findings = checkState(state).findings.filter(
      (f) => f.severity === "violation",
    );
    expect(findings.some((f) => f.invariant === 19)).toBe(false);
  });
});

describe("node_add and node_update write criteria (criterion 2)", () => {
  it("node_add sets a node's criteria", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const added = await call(app, "node_add", {
      parentId: "P1-N001",
      title: "A new node",
      outcome: "It exists.",
      criteria: [{ id: "1", text: "It works." }],
    });
    expect(added.isError).toBeUndefined();
    const id = added.structuredContent!.nodeId as string;
    expect(stateAtHead(repo).nodes.find((n) => n.id === id)!.criteria).toEqual([
      { id: "1", text: "It works." },
    ]);
  });

  it("node_update sets and clears a node's criteria", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const set = await call(app, "node_update", {
      nodeId: "P1-N004",
      reason: "give it criteria",
      criteria: [{ id: "1", text: "It works." }],
    });
    expect(set.isError).toBeUndefined();
    expect(
      stateAtHead(repo).nodes.find((n) => n.id === "P1-N004")!.criteria,
    ).toEqual([{ id: "1", text: "It works." }]);
    const cleared = await call(app, "node_update", {
      nodeId: "P1-N004",
      reason: "clear it",
      criteria: null,
    });
    expect(cleared.isError).toBeUndefined();
    expect(
      stateAtHead(repo).nodes.find((n) => n.id === "P1-N004")!.criteria,
    ).toBeUndefined();
  });

  it("refuses a repeated id at node_update, nothing committed", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const refused = await call(app, "node_update", {
      nodeId: "P1-N004",
      reason: "try a repeated id",
      criteria: [
        { id: "1", text: "First." },
        { id: "1", text: "Repeated." },
      ],
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain("P1-N004");
    expect(
      stateAtHead(repo).nodes.find((n) => n.id === "P1-N004")!.criteria,
    ).toBeUndefined();
  });
});

describe("task_close: a plan or specify step delivers criteria (The field)", () => {
  it("a plan step closing closed delivers criteria, beside outcome and docs", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    await call(app, "task_open", { nodeId: "P1-N002", step: "plan" });
    const closed = await call(app, "task_close", {
      taskId: "T001",
      status: "closed",
      summary: "Planned it, with criteria.",
      outcome: "It exists and works.",
      criteria: [{ id: "1", text: "It works." }],
    });
    expect(closed.isError).toBeUndefined();
    expect(
      stateAtHead(repo).nodes.find((n) => n.id === "P1-N002"),
    ).toMatchObject({
      stage: "planned",
      criteria: [{ id: "1", text: "It works." }],
    });
  });

  it("a specify step closing closed delivers criteria, beside fence, docs and next", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    await call(app, "task_open", { nodeId: "P1-N003", step: "specify" });
    const closed = await call(app, "task_close", {
      taskId: "T001",
      status: "closed",
      summary: "Specified it, with criteria.",
      next: "execute",
      branch: "a-branch",
      criteria: [{ id: "1", text: "It works." }],
    });
    expect(closed.isError).toBeUndefined();
    expect(
      stateAtHead(repo).nodes.find((n) => n.id === "P1-N003")!.criteria,
    ).toEqual([{ id: "1", text: "It works." }]);
  });

  it("an execute step closing closed does not touch criteria", async () => {
    const repo = repoWith(plan());
    const prs = new FakePullRequests();
    const pr = "majodali/project-orchestrator#10";
    const app = appOver(repo, prs);
    await call(app, "task_open", { nodeId: "P1-N004", step: "execute" });
    const closed = await call(app, "task_close", {
      taskId: "T001",
      status: "closed",
      summary: "Built it.",
      pr,
      criteria: [{ id: "1", text: "It works." }],
    });
    expect(closed.isError).toBeUndefined();
    expect(
      stateAtHead(repo).nodes.find((n) => n.id === "P1-N004")!.criteria,
    ).toBeUndefined();
  });
});

describe("criteria_from_notes (The note migration)", () => {
  function stateWithNotes(): State {
    const base = plan();
    return {
      ...base,
      nodes: base.nodes.map((n) =>
        n.id === "P1-N004"
          ? { ...n, note: "Criteria.\n1. First.\n2. Second." }
          : n.id === "P1-N003"
            ? { ...n, note: "Criteria: see the plan for background." }
            : n,
      ),
    };
  }

  it("writes the field for a node answering a list, leaves one answering none", () => {
    const state = stateWithNotes();
    state.tasks.push({
      id: "T001",
      node: "P1-N004",
      step: "execute",
      status: "open",
      role: "implementer",
      model: null,
      session: "me",
      tokens: { in: null, out: null },
      opened: "2026-12-07T00:00:00Z",
      closed: null,
      base: null,
      ref: null,
      pr: null,
      summary: null,
      notes: null,
    });
    const result = migrateCriteriaFromNotes(state, {
      task: "T001",
      reason: "backfill",
      session: "me",
    });
    expect(result.written).toEqual(["P1-N004"]);
    expect(result.alreadyHadField).toEqual([]);
    expect(result.skipped).toEqual([]);
    const n = state.nodes.find((x) => x.id === "P1-N004")!;
    expect(n.criteria).toEqual([
      { id: "1", text: "First." },
      { id: "2", text: "Second." },
    ]);
    // P1-N003's note points elsewhere: no list, so it is left alone,
    // not counted among the skipped (criteriaOf answers "none").
    expect(
      state.nodes.find((x) => x.id === "P1-N003")!.criteria,
    ).toBeUndefined();
  });

  it("skips a node another session's task is open on, naming it", () => {
    const state = stateWithNotes();
    state.tasks.push(
      {
        id: "T001",
        node: "P1-N002",
        step: "plan",
        status: "open",
        role: "planner",
        model: null,
        session: "me",
        tokens: { in: null, out: null },
        opened: "2026-12-07T00:00:00Z",
        closed: null,
        base: null,
        ref: null,
        pr: null,
        summary: null,
        notes: null,
      },
      {
        id: "T002",
        node: "P1-N004",
        step: "execute",
        status: "open",
        role: "implementer",
        model: null,
        session: "someone-else",
        tokens: { in: null, out: null },
        opened: "2026-12-07T00:00:00Z",
        closed: null,
        base: null,
        ref: null,
        pr: null,
        summary: null,
        notes: null,
      },
    );
    const result = migrateCriteriaFromNotes(state, {
      task: "T001",
      reason: "backfill",
      session: "me",
    });
    expect(result.written).toEqual([]);
    expect(result.skipped).toEqual([
      { node: "P1-N004", reason: "task T002 open on it" },
    ]);
    expect(
      state.nodes.find((x) => x.id === "P1-N004")!.criteria,
    ).toBeUndefined();
  });

  it("run a second time writes nothing, and says so", () => {
    const state = stateWithNotes();
    state.tasks.push({
      id: "T001",
      node: "P1-N004",
      step: "execute",
      status: "open",
      role: "implementer",
      model: null,
      session: "me",
      tokens: { in: null, out: null },
      opened: "2026-12-07T00:00:00Z",
      closed: null,
      base: null,
      ref: null,
      pr: null,
      summary: null,
      notes: null,
    });
    migrateCriteriaFromNotes(state, { task: "T001", reason: "backfill" });
    const second = migrateCriteriaFromNotes(state, {
      task: "T001",
      reason: "backfill again",
    });
    expect(second.written).toEqual([]);
    expect(second.alreadyHadField).toEqual(["P1-N004"]);
    expect(second.skipped).toEqual([]);
  });

  it("edits no note", () => {
    const state = stateWithNotes();
    state.tasks.push({
      id: "T001",
      node: "P1-N004",
      step: "execute",
      status: "open",
      role: "implementer",
      model: null,
      session: "me",
      tokens: { in: null, out: null },
      opened: "2026-12-07T00:00:00Z",
      closed: null,
      base: null,
      ref: null,
      pr: null,
      summary: null,
      notes: null,
    });
    const noteBefore = state.nodes.find((n) => n.id === "P1-N004")!.note;
    migrateCriteriaFromNotes(state, { task: "T001", reason: "backfill" });
    expect(state.nodes.find((n) => n.id === "P1-N004")!.note).toBe(noteBefore);
  });

  it("refuses a task that is not open, nothing committed", () => {
    const state = stateWithNotes();
    expect(() =>
      migrateCriteriaFromNotes(state, { task: "T999", reason: "backfill" }),
    ).toThrow(/not an open task/);
  });

  it("the MCP tool writes the field in one commit", async () => {
    const repo = repoWith(stateWithNotes());
    const app = appOver(repo);
    const opened = await call(app, "task_open", {
      nodeId: "P1-N004",
      step: "execute",
    });
    const taskId = opened.structuredContent!.taskId as string;
    const result = await call(app, "criteria_from_notes", {
      task: taskId,
      reason: "backfill the live nodes",
    });
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent!.written).toEqual(["P1-N004"]);
    expect(
      stateAtHead(repo).nodes.find((n) => n.id === "P1-N004")!.criteria,
    ).toEqual([
      { id: "1", text: "First." },
      { id: "2", text: "Second." },
    ]);
  });
});
