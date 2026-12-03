import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../src/httpApp.js";
import { journalPathFor, StateStore } from "../src/model/store.js";
import type { State } from "../src/model/schema.js";
import { decision, sampleState } from "./support/states.js";
import {
  FAKE_MCP_TOKEN,
  FakePullRequests,
  FakeRepository,
  NOW,
  SHA_A,
  viewEnv,
} from "./support/view.js";

/**
 * Every write tool's own `idempotencyKey` (P2-N171, criterion 3): a
 * repeat call naming the same tool and key, within ten minutes,
 * answers the first call's result again and commits nothing.
 */

const ORIGINAL_ENV = { ...process.env };

function repoWith(state: State): FakeRepository {
  const repo = new FakeRepository();
  repo.heads.set("main", SHA_A);
  repo.setFile(SHA_A, "orchestration/state.json", JSON.stringify(state));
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

describe("idempotencyKey (criterion 3)", () => {
  it("node_add with a repeated key adds no second node, answering the first call's own result", async () => {
    const repo = repoWith(sampleState());
    const app = appOver(repo);

    const first = await call(app, "node_add", {
      parentId: null,
      line: "P9",
      title: "A root node",
      outcome: "It exists.",
      ownerInstruction: "the owner dictated this change",
      idempotencyKey: "key-1",
    });
    expect(first.isError).toBeUndefined();
    const nodeId = first.structuredContent!.nodeId as string;
    expect(nodeId).toMatch(/^P9-N\d+$/);
    // The node's own commit, plus the idempotency record appended
    // right after it.
    expect(repo.commits).toHaveLength(2);

    const repeat = await call(app, "node_add", {
      parentId: null,
      line: "P9",
      title: "A root node",
      outcome: "It exists.",
      ownerInstruction: "the owner dictated this change",
      idempotencyKey: "key-1",
    });
    expect(repeat.isError).toBeUndefined();
    expect(repeat.structuredContent).toEqual(first.structuredContent);
    // Nothing committed for the repeat: still the same two commits.
    expect(repo.commits).toHaveLength(2);

    const state = JSON.parse(
      repo.files.get(repo.heads.get("main")!)!.get("orchestration/state.json")!,
    ) as State;
    expect(
      state.nodes.filter((n) => n.parent === null && n.id.startsWith("P9-")),
    ).toHaveLength(1);
  });

  it("decision_close with a repeated key closes the decision once, and answers the first call's result on a resend", async () => {
    const state = sampleState();
    state.decisions.push(
      decision({
        id: "D900",
        node: "P1-N006",
        question: "Should we?",
        options: ["yes", "no"],
        default: "yes",
      }),
    );
    const repo = repoWith(state);
    const app = appOver(repo);

    const first = await call(app, "decision_close", {
      decisionId: "D900",
      chosen: "yes",
      ownerInstruction: "the owner dictated this change",
      idempotencyKey: "key-close-1",
    });
    expect(first.isError).toBeUndefined();
    expect(repo.commits).toHaveLength(2);

    const repeat = await call(app, "decision_close", {
      decisionId: "D900",
      chosen: "yes",
      ownerInstruction: "the owner dictated this change",
      idempotencyKey: "key-close-1",
    });
    expect(repeat.isError).toBeUndefined();
    expect(repeat.structuredContent).toEqual(first.structuredContent);
    expect(repo.commits).toHaveLength(2);

    // A second, genuinely new call — no key — still refuses to close an
    // already-closed decision, proving the repeat above really did
    // nothing rather than happening to be harmless to repeat.
    const withoutKey = await call(app, "decision_close", {
      decisionId: "D900",
      chosen: "yes",
      ownerInstruction: "the owner dictated this change",
    });
    expect(withoutKey.isError).toBe(true);
  });

  it("answers a fresh call when the key is new, even for the same tool and arguments", async () => {
    const repo = repoWith(sampleState());
    const app = appOver(repo);

    const first = await call(app, "node_add", {
      parentId: null,
      line: "P9",
      title: "A root node",
      outcome: "It exists.",
      ownerInstruction: "the owner dictated this change",
      idempotencyKey: "key-a",
    });
    const second = await call(app, "node_add", {
      parentId: null,
      line: "P9",
      title: "A root node",
      outcome: "It exists.",
      ownerInstruction: "the owner dictated this change",
      idempotencyKey: "key-b",
    });
    expect(first.structuredContent!.nodeId).not.toBe(
      second.structuredContent!.nodeId,
    );
  });
});
