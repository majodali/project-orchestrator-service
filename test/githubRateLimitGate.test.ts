import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../src/httpApp.js";
import { journalPathFor, StateStore } from "../src/model/store.js";
import type { FireRuntime } from "../src/fire/run.js";
import { githubRateLimitTrackerForTests } from "../src/planRegister/defaultFetcher.js";
import { resetPendingCheckSkipsForTests } from "../src/fire/checkSkip.js";
import { sampleState, stateJson } from "./support/states.js";
import {
  FAKE_MCP_TOKEN,
  FakePullRequests,
  FakeRepository,
  NOW,
  SHA_A,
  viewEnv,
} from "./support/view.js";

/**
 * The low-allowance skip (node P2-N179, criterion 3): "the after-
 * commit checks ... are skipped first, so writes by sessions and the
 * owner keep going; a skipped check is journalled and runs on a later
 * write." Each write below closes a different open decision of
 * `sampleState()` (D001, then D002), through the state tools exactly
 * as a session would — the same path `test/stateTools.test.ts` uses.
 */

const ORIGINAL_ENV = { ...process.env };
beforeEach(() => {
  viewEnv();
  resetPendingCheckSkipsForTests();
  githubRateLimitTrackerForTests().resetForTests();
});
afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
  resetPendingCheckSkipsForTests();
  githubRateLimitTrackerForTests().resetForTests();
});

function repoWith(): FakeRepository {
  const repo = new FakeRepository();
  repo.heads.set("main", SHA_A);
  repo.setFile(SHA_A, "orchestration/state.json", stateJson(sampleState()));
  repo.setFile(SHA_A, journalPathFor(NOW), "");
  return repo;
}

function markAllowanceLow(): void {
  const headers: Record<string, string> = {
    "x-ratelimit-remaining": "5",
    "x-ratelimit-limit": "5000",
    "x-ratelimit-reset": "1800000000",
  };
  githubRateLimitTrackerForTests().record({
    ok: true,
    status: 200,
    headers: { get: (name: string) => headers[name.toLowerCase()] ?? null },
  } as unknown as Response);
}

async function closeDecision(
  app: ReturnType<typeof createApp>,
  decisionId: string,
  chosen: string,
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
      params: {
        name: "decision_close",
        arguments: {
          decisionId,
          chosen,
          ownerInstruction: "the owner dictated this change",
        },
      },
    }),
  });
  expect(res.status).toBe(200);
  const body = (await res.json()) as {
    result: { isError?: boolean; content: Array<{ text: string }> };
  };
  expect(body.result.isError).toBeUndefined();
}

function journalTextAtHead(repo: FakeRepository): string {
  const sha = repo.heads.get("main")!;
  const atSha = repo.files.get(sha);
  if (!atSha) return "";
  let out = "";
  for (const [path, content] of atSha) {
    if (path.startsWith("orchestration/journal/")) out += content;
  }
  return out;
}

function appFor(
  repo: FakeRepository,
  fire: FireRuntime,
): ReturnType<typeof createApp> {
  const store = new StateStore({ reader: repo, writer: repo, now: () => NOW });
  return createApp({
    state: {
      store,
      now: () => NOW,
      pullRequests: new FakePullRequests(),
      fire,
    },
  });
}

function fireRuntimeOver(repo: FakeRepository): FireRuntime {
  return {
    settingsReader: repo,
    getToken: async () => "sk-ant-oat01-fake",
    fire: async () => ({
      type: "routine_fire",
      claudeCodeSessionId: "session_fired",
      claudeCodeSessionUrl: "https://claude.ai/code/session_fired",
    }),
    now: () => NOW,
  };
}

describe("the after-commit checks, skipped first when GitHub's allowance is low", () => {
  it("costs no extra GitHub call beyond the write itself, unlike the same write at a normal allowance", async () => {
    // Two independent repositories, closing the same decision the same
    // way: the only difference between them is the allowance at the
    // moment of the write. Whatever else a write's after-commit checks
    // cost (the watch check, the run-done check — outside this node's
    // scope), it costs the same in both, so the difference between the
    // two totals below is exactly what skipping the fire check (and
    // the merge watch behind it) saves.
    const lowRepo = repoWith();
    const lowApp = appFor(lowRepo, fireRuntimeOver(lowRepo));
    markAllowanceLow();
    await closeDecision(lowApp, "D001", "git");
    const lowTotal = lowRepo.resolveCalls.length + lowRepo.readCalls.length;

    githubRateLimitTrackerForTests().resetForTests();
    const normalRepo = repoWith();
    const normalApp = appFor(normalRepo, fireRuntimeOver(normalRepo));
    await closeDecision(normalApp, "D001", "git");
    const normalTotal =
      normalRepo.resolveCalls.length + normalRepo.readCalls.length;

    expect(lowTotal).toBeLessThan(normalTotal);
    expect(journalTextAtHead(lowRepo)).not.toContain("check-skipped");
  });

  it("journals the skip, batched, the next write makes once the allowance is no longer low", async () => {
    const repo = repoWith();
    const app = appFor(repo, fireRuntimeOver(repo));

    markAllowanceLow();
    await closeDecision(app, "D001", "git");
    expect(journalTextAtHead(repo)).not.toContain("check-skipped");

    // Nothing re-arms the check specially: the next write's own
    // after-commit checks simply run, as they always do; the skip note
    // is flushed, batched, before they do.
    githubRateLimitTrackerForTests().resetForTests();
    await closeDecision(app, "D002", "yes");

    const journalText = journalTextAtHead(repo);
    expect(journalText).toContain("check-skipped");
    expect(journalText).toContain("github-rate-limit-low");
  });
});
