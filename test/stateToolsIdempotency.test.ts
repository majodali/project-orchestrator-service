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
 * Every write tool's own `idempotencyKey` (P2-N171 criterion 3; P2-N206
 * criteria 1-2): a repeat call naming the same tool and key, within ten
 * minutes, answers the first call's result again and commits nothing;
 * the same key naming different arguments is refused outright. The
 * record a resend is matched against is made right after the write's
 * own commit lands, before the slow post-commit checks run — never only
 * once those have also finished, the gap that lost T733's own answer on
 * eed3469 (P2-N206's note).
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

  it("node_add: the same key naming different arguments is refused, never answered from the old line or run again (criterion 2)", async () => {
    const repo = repoWith(sampleState());
    const app = appOver(repo);

    const first = await call(app, "node_add", {
      parentId: null,
      line: "P9",
      title: "A root node",
      outcome: "It exists.",
      ownerInstruction: "the owner dictated this change",
      idempotencyKey: "key-reused",
    });
    expect(first.isError).toBeUndefined();
    expect(repo.commits).toHaveLength(2);

    const conflicting = await call(app, "node_add", {
      parentId: null,
      line: "P9",
      title: "A DIFFERENT root node",
      outcome: "It exists.",
      ownerInstruction: "the owner dictated this change",
      idempotencyKey: "key-reused",
    });
    expect(conflicting.isError).toBe(true);
    expect(conflicting.content[0]!.text).toContain("different arguments");
    // Nothing committed for the conflicting call: still the same two.
    expect(repo.commits).toHaveLength(2);
  });
});

/**
 * A commit whose answer is lost, and its resend (P2-N206 criterion 1):
 * simulates the gap the node's own note describes — the write's own
 * commit lands, but the idempotency record that would answer a resend
 * never does (there, the gateway's integration timeout while the slow
 * post-commit checks ran; here, the record's own commit made to fail
 * directly) — and checks what a resend does when it finds no record to
 * answer from.
 */
describe("a commit whose answer is lost (criterion 1)", () => {
  /** Makes `repo`'s `n`th `commitFiles` call (1-based) throw, as if
   * that commit's own answer never came back; every other call runs
   * for real. */
  function failNthCommit(repo: FakeRepository, n: number): void {
    const real = repo.commitFiles.bind(repo);
    let calls = 0;
    repo.commitFiles = (request) => {
      calls += 1;
      if (calls === n) {
        return Promise.reject(
          new Error("simulated: this commit's own answer never came back"),
        );
      }
      return real(request);
    };
  }

  it("task_open: a resend finds no record and re-runs, which the state's own invariants refuse rather than silently duplicate", async () => {
    const repo = repoWith(sampleState());
    const app = appOver(repo);
    // The 1st commitFiles call is task_open's own write (the task
    // opens for real); the 2nd would be the idempotency record.
    failNthCommit(repo, 2);

    const first = await call(app, "task_open", {
      nodeId: "P1-N006",
      step: "execute",
      role: "implementer",
      summary: "Build it.",
      taken: "assistant",
      idempotencyKey: "key-open-1",
    });
    expect(first.isError).toBeUndefined();
    expect(first.structuredContent!.taskId).toBe("T004");
    // The task opened; the record that would have answered a resend
    // did not land (recordIdempotentResult logs the failure, never
    // throws it back at the caller who already has a good answer).
    // Node P2-N266 (criteria 1 and 3) adds a second commit here: the
    // service-error journal line that failure appends.
    expect(repo.commits).toHaveLength(2);

    const resend = await call(app, "task_open", {
      nodeId: "P1-N006",
      step: "execute",
      role: "implementer",
      summary: "Build it.",
      taken: "assistant",
      idempotencyKey: "key-open-1",
    });
    // No ledger entry to answer from: task_open runs again, exactly as
    // it did for T733 on eed3469 — and is refused by the same
    // invariant that refused it then, naming the task already open,
    // never a second, duplicate one.
    expect(resend.isError).toBe(true);
    expect(resend.content[0]!.text).toContain("task T004 is open on it");
  });

  it("task_close: a resend finds no record and re-runs, which the state's own invariants refuse as already closed", async () => {
    const repo = repoWith(sampleState());
    const app = appOver(repo);
    const opened = await call(app, "task_open", {
      nodeId: "P1-N006",
      step: "execute",
      role: "implementer",
      summary: "Build it.",
      taken: "assistant",
    });
    expect(opened.isError).toBeUndefined();
    const taskId = opened.structuredContent!.taskId as string;

    // The 1st commitFiles call from here on is task_close's own write;
    // the 2nd would be the idempotency record.
    failNthCommit(repo, 2);

    const first = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Built it.",
      pr: "majodali/project-orchestrator-service#99",
      tokensIn: 1000,
      tokensOut: 200,
      idempotencyKey: "key-close-1",
    });
    expect(first.isError).toBeUndefined();

    const resend = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Built it.",
      pr: "majodali/project-orchestrator-service#99",
      tokensIn: 1000,
      tokensOut: 200,
      idempotencyKey: "key-close-1",
    });
    expect(resend.isError).toBe(true);
    expect(resend.content[0]!.text).toContain(
      `task ${taskId} is closed, not open`,
    );
  });

  it("task_close: the same key naming a different status is refused outright, never run (criterion 2)", async () => {
    const repo = repoWith(sampleState());
    const app = appOver(repo);
    const opened = await call(app, "task_open", {
      nodeId: "P1-N006",
      step: "execute",
      role: "implementer",
      summary: "Build it.",
      taken: "assistant",
    });
    const taskId = opened.structuredContent!.taskId as string;

    const first = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Built it.",
      pr: "majodali/project-orchestrator-service#99",
      idempotencyKey: "key-close-conflict",
    });
    expect(first.isError).toBeUndefined();

    const conflicting = await call(app, "task_close", {
      taskId,
      status: "blocked",
      summary: "Something else went wrong.",
      idempotencyKey: "key-close-conflict",
    });
    expect(conflicting.isError).toBe(true);
    expect(conflicting.content[0]!.text).toContain("different arguments");
  });

  it("node_update: without the record, a resend re-runs and is refused as no change at all, unlike the call it resends", async () => {
    const repo = repoWith(sampleState());
    const app = appOver(repo);
    // The 1st commitFiles call is node_update's own write; the 2nd
    // would be the idempotency record.
    failNthCommit(repo, 2);

    const first = await call(app, "node_update", {
      nodeId: "P1-N006",
      stage: "executing",
      reason: "work started",
      ownerInstruction: "the owner dictated this change",
      idempotencyKey: "key-update-1",
    });
    expect(first.isError).toBeUndefined();
    expect(first.structuredContent!.changes).toEqual([
      "stage specified -> executing",
    ]);
    // Node P2-N266 (criteria 1 and 3): see the task_open case above
    // for why this is now two commits.
    expect(repo.commits).toHaveLength(2);

    const resend = await call(app, "node_update", {
      nodeId: "P1-N006",
      stage: "executing",
      reason: "work started",
      ownerInstruction: "the owner dictated this change",
      idempotencyKey: "key-update-1",
    });
    // No ledger entry to answer from: node_update runs again. The
    // node is already at the stage asked for, so there is nothing left
    // to change — refused outright by the same invariant an unrelated,
    // genuinely empty update would hit, rather than answered with the
    // original's own `changes`. The record made right after the first
    // commit, had it landed, would have answered this resend
    // correctly instead of refusing it.
    expect(resend.isError).toBe(true);
    expect(resend.content[0]!.text).toContain("nothing to change");
    // Node P2-N266 (criteria 1 and 3): the refused resend commits
    // nothing of its own, so this is still just the two commits the
    // first call left (its write, and the service-error journal line
    // for the idempotency record that failed).
    expect(repo.commits).toHaveLength(2);
  });
});
