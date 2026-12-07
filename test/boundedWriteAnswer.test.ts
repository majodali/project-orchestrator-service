import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../src/httpApp.js";
import { StateStore } from "../src/model/store.js";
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
 * The bounded write answer (P2-N081 §4, C3): a write tool's answer
 * carries, in full, the check's warnings about the node written and
 * its descendants — a task's subject resolved through its own node —
 * then counts the rest, naming each by subject; `plan_read`'s
 * `problems` names every warning's subject (F8), so the count
 * resolves to a readable list.
 */

const ORIGINAL_ENV = { ...process.env };

function repoWith(state: State): FakeRepository {
  const repo = new FakeRepository();
  repo.heads.set("main", SHA_A);
  repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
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
): Promise<Record<string, unknown>> {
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
  if (body.result.isError) {
    throw new Error(
      `${name} answered an error: ${body.result.content[0]!.text}`,
    );
  }
  return body.result.structuredContent!;
}

/** A root, the node a test writes to, a descendant carrying a stale
 * hold, a task under the written node closed with no PR and no
 * summary, and a sibling outside the written subtree also carrying a
 * stale hold: one warning in scope by node identifier, one in scope
 * by task identifier resolved through its node, one out of scope. */
function fixtureState(): State {
  const root = node({
    id: "P9-N201",
    title: "The root above the written node",
    stage: "broken-down",
  });
  const written = node({
    id: "P9-N202",
    title: "The node a session writes to",
    stage: "broken-down",
    parent: "P9-N201",
  });
  const descendant = node({
    id: "P9-N203",
    title: "A descendant carrying a stale hold",
    stage: "done",
    parent: "P9-N202",
    hold: { kind: "blocked", reason: "left over after the move to done" },
    done: "2026-10-01",
  });
  const sibling = node({
    id: "P9-N204",
    title: "A sibling node outside the written subtree",
    stage: "done",
    parent: "P9-N201",
    hold: { kind: "gated", reason: "left over after the move to done" },
    done: "2026-10-01",
  });
  const taskUnderWritten = task({
    id: "T900",
    node: "P9-N202",
    status: "closed",
    pr: null,
    summary: null,
  });
  return {
    schema: 0,
    project: "majodali/project-orchestrator",
    nodes: [root, written, descendant, sibling],
    tasks: [taskUnderWritten],
    decisions: [],
    // Named, so this fixture's own warnings are the only ones in
    // scope: an unnamed line would add its own (invariant 17,
    // P5-N099), with no node to resolve it against.
    lines: { P9: { name: "The fixture's own line", purpose: "Testing." } },
  };
}

describe("the bounded write answer (P2-N081 §4)", () => {
  beforeEach(() => viewEnv());
  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
  });

  it(
    "answers in full the warnings about the node written and its " +
      "descendants, a task's subject resolved through its own node, " +
      "and counts the rest by subject (criterion 10)",
    async () => {
      const app = appOver(repoWith(fixtureState()));
      const write = await call(app, "node_update", {
        nodeId: "P9-N202",
        note: "measured",
        reason: "bounded-write-answer test",
        ownerInstruction: "the owner dictated this change",
      });

      const warnings = write.warnings as string[];
      expect(warnings.some((w) => w.startsWith("P9-N203:"))).toBe(true);
      expect(warnings.some((w) => w.startsWith("T900:"))).toBe(true);
      expect(warnings.some((w) => w.includes("P9-N204"))).toBe(false);

      const omitted = write.warningsOmitted as {
        count: number;
        subjects: string[];
      };
      expect(omitted.count).toBe(1);
      expect(omitted.subjects).toEqual(["P9-N204"]);
    },
  );

  it("omits warningsOmitted when nothing is left out", async () => {
    const state = fixtureState();
    state.nodes = state.nodes.filter((n) => n.id !== "P9-N204");
    const app = appOver(repoWith(state));
    const write = await call(app, "node_update", {
      nodeId: "P9-N202",
      note: "measured",
      reason: "bounded-write-answer test",
      ownerInstruction: "the owner dictated this change",
    });
    expect(write.warningsOmitted).toBeUndefined();
  });

  it("names each warning's subject in plan_read's problems (F8, criterion 20)", async () => {
    const app = appOver(repoWith(fixtureState()));
    const bare = await call(app, "plan_read");
    const problems = bare.problems as string[];
    expect(problems.some((p) => p.includes("P9-N203"))).toBe(true);
    expect(problems.some((p) => p.includes("P9-N204"))).toBe(true);
    expect(problems.some((p) => p.includes("T900"))).toBe(true);
  });

  it("counts every warning out when the write names no node (a project decision)", async () => {
    const state = fixtureState();
    const app = appOver(repoWith(state));
    const close = await call(app, "decision_open", {
      nodeId: null,
      question: "A project-wide question with no node of its own?",
      default: "yes",
      ownerInstruction: "the owner dictated this change",
    });
    expect(close.warnings).toEqual([]);
    const omitted = close.warningsOmitted as {
      count: number;
      subjects: string[];
    };
    expect(omitted.count).toBe(3);
    expect(omitted.subjects.sort()).toEqual(["P9-N203", "P9-N204", "T900"]);
  });
});
