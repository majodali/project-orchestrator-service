import { describe, expect, it, vi } from "vitest";

import {
  createPostCommitChecks,
  type CheckEntry,
} from "../src/model/postCommitChecks.js";
import { CHECK_TIME_MARGIN_MS } from "../src/model/checkBudget.js";
import { journalPathFor, StateStore, STATE_PATH } from "../src/model/store.js";
import type { State } from "../src/model/schema.js";
import type { MailboxComments } from "../src/wake/mailboxComment.js";
import { node, stateJson } from "./support/states.js";
import { FakeRepository, NOW } from "./support/view.js";

/**
 * `src/model/postCommitChecks.ts` (node P2-N276, criteria 9 and 10):
 * the shared dispatch both a checks run and the in-request fallback
 * call, and the shared read of one sha pair's state across the watch
 * and run-done checks.
 */

class FakeMailboxComments implements MailboxComments {
  readonly posted: Array<{ ref: string; body: string }> = [];
  async post(ref: string, body: string) {
    this.posted.push({ ref, body });
    return { id: 1, htmlUrl: `https://github.com/${ref}#issuecomment-1` };
  }
  async checkOpenDraft(): Promise<void> {}
}

function baseState(budgeted: boolean): State {
  return {
    schema: 0,
    project: "majodali/project-orchestrator",
    nodes: [
      node({
        id: "P1-N001",
        title: "A node",
        stage: "executing",
        ...(budgeted ? { budget: { pullRequests: 5, until: null } } : {}),
      }),
    ],
    tasks: [],
    decisions: [],
  };
}

describe("one checks run shares its state read between the watch and run-done checks (criterion 9)", () => {
  it("reads the sha pair's state exactly twice, not four times, running both checks for one entry", async () => {
    const repo = new FakeRepository();
    const parentSha = "a".repeat(40);
    repo.heads.set("main", parentSha);
    repo.setFile(parentSha, STATE_PATH, stateJson(baseState(false)));
    repo.setFile(
      parentSha,
      "orchestration/orchestrator.json",
      JSON.stringify({ watch: { enabled: true, perDayCap: 10 } }),
    );
    repo.setFile(parentSha, journalPathFor(NOW), "");
    const budgeted = baseState(true);
    const commit = await repo.commitFiles({
      branch: "main",
      expectedHeadSha: parentSha,
      message: "budget the node",
      files: new Map([[STATE_PATH, stateJson(budgeted)]]),
    });
    const sha = commit.sha;

    const store = () =>
      new StateStore({ reader: repo, writer: repo, now: () => NOW });
    const mailboxComments = new FakeMailboxComments();
    const watchRuntime = {
      settingsReader: repo,
      getMailboxComments: () => mailboxComments,
      now: () => NOW,
    };
    const fireRuntime = {
      settingsReader: repo,
      getToken: async () => "sk-ant-oat01-fake",
      fire: vi.fn(),
      now: () => NOW,
    };

    const checks = createPostCommitChecks({
      store,
      now: () => NOW,
      fireRuntime: () => fireRuntime,
      watchRuntime: () => watchRuntime,
      triagerRuntime: () => undefined,
      checkPullRequestWatches: async () => {},
      marginMs: CHECK_TIME_MARGIN_MS,
    });

    // `readStateAt` is the one method both the watch and run-done
    // checks call for their own before/after diff (criterion 9); a
    // test of the *shared read* has to isolate it from the unrelated
    // reads `runWatchCheck` and `runFireCheck` make on their own, at
    // head, for their own settings and ledgers — both of which also
    // happen to resolve to this same `sha`, so counting raw
    // `readFileAtSha` calls on the fake repository cannot tell the
    // two apart.
    const readStateAtSpy = vi.spyOn(StateStore.prototype, "readStateAt");

    const entry: CheckEntry = { sha, parentSha, session: null };
    const deferred = await checks.runFor(entry);

    expect(deferred).toEqual([]);
    expect(readStateAtSpy).toHaveBeenCalledTimes(2);
    expect(readStateAtSpy.mock.calls.map(([s]) => s).sort()).toEqual(
      [parentSha, sha].sort(),
    );
    readStateAtSpy.mockRestore();
    // Fire never actually fired (disabled settings): confirms this
    // test exercised the real fire check, not a stub standing in for
    // it, and that it took the safe, no-call path.
    expect(fireRuntime.fire).not.toHaveBeenCalled();
  });
});
