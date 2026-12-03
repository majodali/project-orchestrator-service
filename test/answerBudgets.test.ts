import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../src/httpApp.js";
import { ANSWER_BUDGETS, answerBytes } from "../src/model/answerBudgets.js";
import { StateStore } from "../src/model/store.js";
import type { State } from "../src/model/schema.js";
import { decision, node, sampleState, stateJson } from "./support/states.js";
import { repositoryd4cbb7e } from "./support/fixturesd4cbb7e.js";
import {
  FAKE_MCP_TOKEN,
  FakePullRequests,
  FakeRepository,
  NOW,
  SHA_A,
  viewEnv,
} from "./support/view.js";

const ORIGINAL_ENV = { ...process.env };

/**
 * The answer-budget harness (P2-N081 §5, C1): measures the four answer
 * shapes the specification's table names, over the fixture and over
 * two larger synthetic states, so a later child (C2, C3) inherits a
 * harness that already shows what grows with the plan and what does
 * not (criterion 13).
 */

const CLAIMED = "P9-N002";
const ROOT = "P9-N001";
const STANDING_COUNT = 5;
const ANCESTOR_DECISION_COUNT = 3;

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

/**
 * A state with one claimed node under one ancestor, a fixed number of
 * closed ancestor decisions and standing precedents, padded with
 * `totalNodes - 2` independent, already-done filler nodes: the fixed
 * parts a claim or a write answers from stay the same size how ever
 * many filler nodes are added, so a test over two sizes shows what
 * does, and does not, grow with the plan.
 */
function syntheticState(
  totalNodes: number,
  counts: { standing?: number; ancestorDecisions?: number } = {},
): State {
  const standingCount = counts.standing ?? STANDING_COUNT;
  const ancestorDecisionCount =
    counts.ancestorDecisions ?? ANCESTOR_DECISION_COUNT;
  const root = node({
    id: ROOT,
    title: "The root of the synthetic plan",
    stage: "broken-down",
  });
  const claimed = node({
    id: CLAIMED,
    title: "The node every claim and write is measured on",
    stage: "specified",
    parent: ROOT,
  });
  const decisions = [
    ...Array.from({ length: ancestorDecisionCount }, (_, i) =>
      decision({
        id: `D${100 + i}`,
        node: ROOT,
        question: `Ancestor decision ${i}, closed and read on every claim on this node?`,
        default: "yes",
        chosen: "yes",
        decided: "2026-10-01",
      }),
    ),
    ...Array.from({ length: standingCount }, (_, i) =>
      decision({
        id: `RU-${900 + i}`,
        node: null,
        question: `Standing precedent ${i}, read on every claim, wherever it arose?`,
        chosen: "yes",
        decided: "2026-10-01",
        standing: true,
      }),
    ),
  ];
  const fillers = Array.from({ length: totalNodes - 2 }, (_, i) =>
    node({
      id: `P8-N${String(i + 1).padStart(3, "0")}`,
      title: `Filler node number ${i + 1}`,
      stage: "done",
      done: "2026-10-01",
    }),
  );
  return {
    schema: 0,
    project: "majodali/project-orchestrator",
    nodes: [root, claimed, ...fillers],
    tasks: [],
    decisions,
  };
}

/** The four shapes, measured over one state. */
async function measure(state: State): Promise<Record<string, number>> {
  const app = appOver(repoWith(state));
  const bareRead = await call(app, "plan_read");
  const nodeRead = await call(app, "plan_read", { node: CLAIMED });
  const claim = await call(app, "task_next", { role: "implementer" });
  const write = await call(app, "node_update", {
    nodeId: CLAIMED,
    note: "measured",
    reason: "answer-budget measurement",
    ownerInstruction: "the owner dictated this change",
  });
  return {
    bareIndex: answerBytes(bareRead),
    node: answerBytes(nodeRead),
    claim: answerBytes(claim),
    write: answerBytes(write),
  };
}

describe("the answer budgets (P2-N081 §5)", () => {
  beforeEach(() => viewEnv());
  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
  });

  it("names the four budgets of the specification's table, and nothing else does", () => {
    expect(ANSWER_BUDGETS.claimEnvelope.bytes).toBe(24 * 1024);
    expect(ANSWER_BUDGETS.nodeIndex.bytes).toBe(200);
    expect(ANSWER_BUDGETS.writeAnswer.bytes).toBe(4 * 1024);
    expect(ANSWER_BUDGETS.nodeDetail.bytes).toBeNull();
    expect(answerBytes({ a: 1 })).toBe(
      Buffer.byteLength(JSON.stringify({ a: 1 }, null, 2), "utf8"),
    );
  });

  it("records the measured bytes of each of the four answer shapes over the fixture (criterion 15)", async () => {
    const repo = repositoryd4cbb7e();
    const app = appOver(repo);
    const bare = await call(app, "plan_read");
    const nodes = bare.nodes as Array<{ id: string }>;
    const firstId = nodes[0]!.id;
    const nodeRead = await call(app, "plan_read", { node: firstId });
    const claim = await call(app, "task_next", {});
    const write = await call(app, "node_update", {
      nodeId: firstId,
      note: "measured",
      reason: "answer-budget measurement",
      ownerInstruction: "the owner dictated this change",
    });
    const perNode = answerBytes(nodes) / nodes.length;
    // Recorded whichever way it falls (RU-019): the budget is a design
    // target the node index meets by construction, not a truncation
    // the service enforces at runtime.
    console.log(
      `answer shapes over the fixture (${nodes.length} nodes):\n` +
        `  bare index: ${answerBytes(bare)} bytes, ${perNode.toFixed(1)} B/node (budget ${ANSWER_BUDGETS.nodeIndex.bytes} B/node)\n` +
        `  node:       ${answerBytes(nodeRead)} bytes (budget: none)\n` +
        `  claim:      ${answerBytes(claim)} bytes (budget ${ANSWER_BUDGETS.claimEnvelope.bytes} bytes)\n` +
        `  write:      ${answerBytes(write)} bytes (budget ${ANSWER_BUDGETS.writeAnswer.bytes} bytes)`,
    );
    expect(perNode).toBeLessThanOrEqual(ANSWER_BUDGETS.nodeIndex.bytes);
  });

  it("answers plan_read with node, and with detail: true, in full for a node with a long note (criterion 14)", async () => {
    const longNote = "x".repeat(20_000);
    const state = sampleState();
    state.nodes[1]!.note = longNote;
    const app = appOver(repoWith(state));

    const nodeRead = await call(app, "plan_read", { node: "P1-N002" });
    const read = nodeRead.node as { note: string };
    expect(read.note).toBe(longNote);
    expect(read.note).toHaveLength(20_000);

    const detailed = await call(app, "plan_read", { detail: true });
    const nodes = detailed.nodes as Array<Record<string, unknown>>;
    expect(nodes).toHaveLength(state.nodes.length);
    const detailedNode = nodes.find((n) => n.id === "P1-N002")!;
    // detail: true carries today's ten fields, never the note (P2-N081
    // §1); the long note elsewhere in the state does not shrink or drop
    // this node's own fields.
    expect(detailedNode.note).toBeUndefined();
    expect(detailedNode.title).toBe("The part that is done");
    expect(detailedNode.done).toBe("2026-10-01");
  });

  it("does not grow the claim or the write answer with the number of nodes (criterion 13)", async () => {
    const small = await measure(syntheticState(193));
    const large = await measure(syntheticState(400));

    console.log(
      "answer shapes, 193 vs 400 nodes:\n" +
        `  bare index: ${small.bareIndex} -> ${large.bareIndex} bytes\n` +
        `  node:       ${small.node} -> ${large.node} bytes\n` +
        `  claim:      ${small.claim} -> ${large.claim} bytes\n` +
        `  write:      ${small.write} -> ${large.write} bytes`,
    );

    expect(large.claim).toBeLessThanOrEqual(small.claim);
    expect(large.write).toBeLessThanOrEqual(small.write);
    // The claim carries the ancestors' decisions and the standing
    // block; both are fixed in `syntheticState`, so the claim stays
    // under the budget C2 will enforce once its own answer is leaner.
    expect(small.claim).toBeLessThanOrEqual(ANSWER_BUDGETS.claimEnvelope.bytes);
    expect(large.claim).toBeLessThanOrEqual(ANSWER_BUDGETS.claimEnvelope.bytes);
    // The node index, and only the node index, grows with plan size.
    expect(large.bareIndex).toBeGreaterThan(small.bareIndex);
  });
});

/**
 * The claim's envelope (P2-N081 §2-3, C2): everything `task_next` and
 * `task_open` answer besides the claimed node's own record. The
 * reduction itself is tested directly in test/claimEnvelope.test.ts,
 * at byte thresholds this harness cannot pin exactly; here, the full
 * tool answers are exercised end to end.
 */
describe("the claim's envelope (P2-N081 §2-3, C2)", () => {
  beforeEach(() => viewEnv());
  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
  });

  it("answers the claimed node's own record whole, note included, even for a node with a note over 15,000 characters (criterion 8)", async () => {
    const longNote = "x".repeat(15_500);
    const state = syntheticState(200, { standing: 100 });
    const claimed = state.nodes.find((n) => n.id === CLAIMED)!;
    claimed.note = longNote;
    const app = appOver(repoWith(state));
    const claim = await call(app, "task_next", { role: "implementer" });
    const next = claim.next as { node: { note: string } };
    expect(next.node.note).toBe(longNote);
    expect(next.node.note).toHaveLength(15_500);
  });

  it("keeps every claim's envelope under 24 KB and no standing precedent missing by identifier, over 200 nodes and 100 standing precedents (criterion 12)", async () => {
    const state = syntheticState(200, { standing: 100 });
    const standingIds = state.decisions
      .filter((d) => d.standing)
      .map((d) => d.id);
    const app = appOver(repoWith(state));
    const claim = await call(app, "task_next", { role: "implementer" });
    const next = claim.next as Record<string, unknown>;
    const envelope = Object.fromEntries(
      Object.entries(next).filter(([key]) => key !== "node"),
    );
    const envelopeBytes = answerBytes(envelope);
    console.log(
      `the claim's envelope over 200 nodes and 100 standing precedents: ${envelopeBytes} bytes (budget ${ANSWER_BUDGETS.claimEnvelope.bytes})`,
    );
    expect(envelopeBytes).toBeLessThanOrEqual(
      ANSWER_BUDGETS.claimEnvelope.bytes,
    );
    const standing = (next as { standing: Array<{ id: string }> }).standing;
    expect(standing.map((s) => s.id).sort()).toEqual([...standingIds].sort());
  });

  it("describes, for task_next and task_open, what the claim carries and leaves out (criterion 16)", async () => {
    const app = appOver(repoWith(sampleState()));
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
        params: {},
      }),
    });
    const body = (await res.json()) as {
      result: { tools: Array<{ name: string; description: string }> };
    };
    const byName = new Map(
      body.result.tools.map((t) => [t.name, t.description]),
    );
    for (const name of ["task_next", "task_open"]) {
      const description = byName.get(name)!;
      expect(description).toContain("P2-N081");
      expect(description).toContain("24 KB");
    }
  });
});
