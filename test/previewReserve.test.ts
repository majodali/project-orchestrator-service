import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../src/httpApp.js";
import { previewReservedLine } from "../src/fire/ledger.js";
import { StateStore } from "../src/model/store.js";
import type { State } from "../src/model/schema.js";
import { node, stateJson, task } from "./support/states.js";
import {
  FAKE_MCP_TOKEN,
  FakePreviewDispatch,
  FakePullRequestDetails,
  FakePullRequests,
  FakeRepository,
  NOW,
  SHA_A,
  viewEnv,
} from "./support/view.js";

/**
 * `preview_reserve` (P2-N194, D473): takes the preview stack for the
 * check node whose open `verify` task the caller holds, dispatches the
 * run for each of the verified node's pull requests, and answers
 * `{ preview, reservation }`; `release: true` frees it instead. A
 * `verify` claim (`task_open`) never dispatches any more — that moved
 * here — and instead answers `previewReservation` (criterion 7, tested
 * at the bottom of this file).
 */

const ORIGINAL_ENV = { ...process.env };
const PR = "majodali/project-orchestrator#51";
const SECOND_PR = "majodali/project-orchestrator#52";
const WORKFLOW = ".github/workflows/preview.yml";
const ENDPOINT = "https://preview.example.execute-api.us-west-2.amazonaws.com";
const DEPLOY = `majodali/project-orchestrator|${WORKFLOW}|${ENDPOINT}`;
const REPOSITORY = "majodali/project-orchestrator";
const VERIFY_SESSION = "session_reviewer_abcdefghijklmnop";
const OTHER_SESSION = "session_other_abcdefghijklmnop";

/** A node already `verifying`, with its check node's `verify` task
 * open and held by `VERIFY_SESSION` — what every test here starts
 * from, since `preview_reserve` only ever acts on a node in that
 * shape. */
function stateVerifying(): State {
  return {
    schema: 0,
    project: REPOSITORY,
    nodes: [
      node({ id: "P1-N001", title: "The line of work", stage: "broken-down" }),
      node({
        id: "P1-N002",
        title: "The part to build",
        stage: "verifying",
        parent: "P1-N001",
      }),
      node({
        id: "P1-N003",
        title: "Verification of The part to build",
        kind: "check",
        stage: "specified",
        parent: "P1-N002",
        outcome: "P1-N002 is verified against its outcome.",
      }),
    ],
    tasks: [
      task({ id: "T001", node: "P1-N002", pr: PR, step: "execute" }),
      task({
        id: "T002",
        node: "P1-N003",
        step: "verify",
        status: "open",
        session: VERIFY_SESSION,
        closed: null,
      }),
    ],
    decisions: [],
  };
}

/** A second verified node and check node in the same repository, its
 * own `verify` task open and held by `OTHER_SESSION`: two nodes
 * contending for the one stack (criterion 5). */
function addSecondVerifying(state: State): void {
  state.nodes.push(
    node({
      id: "P1-N004",
      title: "The second part to build",
      stage: "verifying",
      parent: "P1-N001",
    }),
    node({
      id: "P1-N005",
      title: "Verification of the second part to build",
      kind: "check",
      stage: "specified",
      parent: "P1-N004",
      outcome: "P1-N004 is verified against its outcome.",
    }),
  );
  state.tasks.push(
    task({ id: "T003", node: "P1-N004", pr: SECOND_PR, step: "execute" }),
    task({
      id: "T004",
      node: "P1-N005",
      step: "verify",
      status: "open",
      session: OTHER_SESSION,
      closed: null,
    }),
  );
}

function repoWith(state: State): FakeRepository {
  const repo = new FakeRepository();
  repo.heads.set("main", SHA_A);
  repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
  return repo;
}

function appOver(
  repo: FakeRepository,
  pullRequests = new FakePullRequests(),
  previewDispatch = new FakePreviewDispatch(),
  pullRequestDetails = new FakePullRequestDetails(),
) {
  const store = new StateStore({ reader: repo, writer: repo, now: () => NOW });
  return createApp({
    state: {
      store,
      now: () => NOW,
      pullRequests,
      previewDispatch,
      pullRequestDetails,
    },
  });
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
      params: { name, arguments: withTaken(name, args) },
    }),
  });
  const body = (await res.json()) as { result: Record<string, unknown> };
  return body.result as {
    isError?: boolean;
    structuredContent?: Record<string, unknown>;
    content: Array<{ text: string }>;
  };
}

beforeEach(() => viewEnv());
afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

describe("preview_reserve (P2-N194, D473)", () => {
  it("reserves a free stack, dispatches each of the verified node's pull requests, and answers reservation", async () => {
    process.env.PREVIEW_DEPLOYS = DEPLOY;
    const repo = repoWith(stateVerifying());
    const dispatch = new FakePreviewDispatch();
    const app = appOver(repo, new FakePullRequests(), dispatch);

    const reserved = await call(app, "preview_reserve", {
      node: "P1-N003",
      session: VERIFY_SESSION,
    });
    expect(reserved.isError).toBeFalsy();
    expect(dispatch.calls).toEqual([
      {
        owner: "majodali",
        repo: "project-orchestrator",
        workflowFile: WORKFLOW,
        pullRequestNumber: 51,
      },
    ]);
    expect(reserved.structuredContent!.preview).toEqual([
      {
        pullRequest: PR,
        endpoint: ENDPOINT,
        workflow: `majodali/project-orchestrator ${WORKFLOW}`,
        dispatched: true,
        runsUrl: `https://github.com/majodali/project-orchestrator/actions/workflows/${WORKFLOW}`,
        note: expect.stringContaining("answers no run identifier"),
      },
    ]);
    expect(reserved.structuredContent!.reservation).toEqual({
      repository: REPOSITORY,
      task: "T002",
      node: "P1-N003",
      pr: PR,
      session: VERIFY_SESSION,
      since: NOW.toISOString().replace(/\.\d{3}Z$/, "Z"),
    });
  });

  it("dispatches each of several pull requests", async () => {
    process.env.PREVIEW_DEPLOYS = DEPLOY;
    const state = stateVerifying();
    state.tasks.push(
      task({ id: "T005", node: "P1-N002", pr: SECOND_PR, step: "execute" }),
    );
    const repo = repoWith(state);
    const dispatch = new FakePreviewDispatch();
    const app = appOver(repo, new FakePullRequests(), dispatch);

    const reserved = await call(app, "preview_reserve", {
      node: "P1-N003",
      session: VERIFY_SESSION,
    });
    expect(reserved.isError).toBeFalsy();
    expect(dispatch.calls.map((c) => c.pullRequestNumber)).toEqual([51, 52]);
    const preview = reserved.structuredContent!.preview as Array<
      Record<string, unknown>
    >;
    expect(preview.map((p) => p.pullRequest)).toEqual([PR, SECOND_PR]);
  });

  it("a second call from the holder re-dispatches and writes no second line; release then lets another task reserve (criterion 6)", async () => {
    process.env.PREVIEW_DEPLOYS = DEPLOY;
    const state = stateVerifying();
    addSecondVerifying(state);
    const repo = repoWith(state);
    const dispatch = new FakePreviewDispatch();
    const app = appOver(repo, new FakePullRequests(), dispatch);

    const first = await call(app, "preview_reserve", {
      node: "P1-N003",
      session: VERIFY_SESSION,
    });
    expect(first.isError).toBeFalsy();
    const firstSince = (
      first.structuredContent!.reservation as Record<string, unknown>
    ).since;

    const second = await call(app, "preview_reserve", {
      node: "P1-N003",
      session: VERIFY_SESSION,
    });
    expect(second.isError).toBeFalsy();
    expect(dispatch.calls.length).toBe(2); // re-dispatched
    expect(
      (second.structuredContent!.reservation as Record<string, unknown>).since,
    ).toBe(firstSince); // no second line: the reservation's `since` is unchanged

    // Another task is refused while T002 holds the stack.
    const blocked = await call(app, "preview_reserve", {
      node: "P1-N005",
      session: OTHER_SESSION,
    });
    expect(blocked.isError).toBe(true);
    expect(blocked.content[0]!.text).toContain("held by task T002");
    expect(dispatch.calls.length).toBe(2); // never dispatched while refused

    const released = await call(app, "preview_reserve", {
      node: "P1-N003",
      session: VERIFY_SESSION,
      release: true,
    });
    expect(released.isError).toBeFalsy();
    expect(released.structuredContent).toEqual({ released: true });
    expect(dispatch.calls.length).toBe(2); // release dispatches nothing

    const now = await call(app, "preview_reserve", {
      node: "P1-N005",
      session: OTHER_SESSION,
    });
    expect(now.isError).toBeFalsy();
    expect(dispatch.calls.length).toBe(3);
  });

  it("resolves two reserves on a free stack to the earlier line, refusing the later and releasing its own (F1, criterion 5)", async () => {
    process.env.PREVIEW_DEPLOYS = DEPLOY;
    const state = stateVerifying();
    addSecondVerifying(state);
    const repo = repoWith(state);
    const dispatch = new FakePreviewDispatch();
    const app = appOver(repo, new FakePullRequests(), dispatch);

    let resolveCount = 0;
    repo.afterResolve = () => {
      resolveCount += 1;
      // After T004's own initial read, but before its reservation
      // commits: another task's reservation, taken first, lands on
      // the branch — simulating the two interleaved appends.
      if (resolveCount === 1) {
        const head = repo.heads.get("main")!;
        const path = "orchestration/journal/2026-10.jsonl";
        const line = previewReservedLine({
          ts: "2026-10-30T11:00:00Z",
          repository: REPOSITORY,
          pr: PR,
          node: "P1-N003",
          task: "T002",
          session: VERIFY_SESSION,
        });
        void repo.commitFiles({
          branch: "main",
          expectedHeadSha: head,
          message: "seed: an earlier reservation",
          files: new Map([[path, `${line}\n`]]),
        });
      }
    };

    const refused = await call(app, "preview_reserve", {
      node: "P1-N005",
      session: OTHER_SESSION,
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain("held by task T002");
    expect(refused.content[0]!.text).toContain("taken before this reservation");
    expect(dispatch.calls).toEqual([]);

    // T002 remains the sole holder: a call for it still succeeds.
    repo.afterResolve = undefined;
    const stillHeld = await call(app, "preview_reserve", {
      node: "P1-N003",
      session: VERIFY_SESSION,
    });
    expect(stillHeld.isError).toBeFalsy();
    expect(
      (stillHeld.structuredContent!.reservation as Record<string, unknown>)
        .since,
    ).toBe("2026-10-30T11:00:00Z");
  });

  it.each(["closed", "blocked", "needs-judgment", "stale"] as const)(
    "the stack frees once the holding task closes %s, with no release line (F1: every close status)",
    async (status) => {
      process.env.PREVIEW_DEPLOYS = DEPLOY;
      const state = stateVerifying();
      addSecondVerifying(state);
      const repo = repoWith(state);
      const dispatch = new FakePreviewDispatch();
      const app = appOver(repo, new FakePullRequests(), dispatch);

      const first = await call(app, "preview_reserve", {
        node: "P1-N003",
        session: VERIFY_SESSION,
      });
      expect(first.isError).toBeFalsy();

      const closed = await call(app, "task_close", {
        taskId: "T002",
        status,
        summary: `Closing T002 as ${status} for the close-status matrix.`,
        pr: PR,
        ...(status === "stale"
          ? {}
          : { report: `Reviewed, closing as ${status}.` }),
      });
      expect(closed.isError).toBeFalsy();

      const second = await call(app, "preview_reserve", {
        node: "P1-N005",
        session: OTHER_SESSION,
      });
      expect(second.isError).toBeFalsy();
      expect(dispatch.calls.length).toBe(2);
    },
  );

  it("reads preview lines spread over both months the journal read covers, oldest first (criterion 2)", async () => {
    process.env.PREVIEW_DEPLOYS = DEPLOY;
    const state = stateVerifying();
    addSecondVerifying(state);
    const repo = repoWith(state);
    // A reservation taken last month, by a task still open: nothing
    // in the current month's file names it, so the holder is found
    // only by reading the previous month's file too, oldest first.
    repo.setFile(
      SHA_A,
      "orchestration/journal/2026-09.jsonl",
      `${previewReservedLine({
        ts: "2026-09-20T09:00:00Z",
        repository: REPOSITORY,
        pr: PR,
        node: "P1-N003",
        task: "T002",
        session: VERIFY_SESSION,
      })}\n`,
    );
    const dispatch = new FakePreviewDispatch();
    const app = appOver(repo, new FakePullRequests(), dispatch);

    const refused = await call(app, "preview_reserve", {
      node: "P1-N005",
      session: OTHER_SESSION,
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain("held by task T002");
    expect(refused.content[0]!.text).toContain("2026-09-20T09:00:00Z");
    expect(dispatch.calls).toEqual([]);

    const stillHeld = await call(app, "preview_reserve", {
      node: "P1-N003",
      session: VERIFY_SESSION,
    });
    expect(stillHeld.isError).toBeFalsy();
    expect(
      (stillHeld.structuredContent!.reservation as Record<string, unknown>)
        .since,
    ).toBe("2026-09-20T09:00:00Z");
  });

  it("a repeated idempotencyKey re-dispatches nothing and answers the first call's own result (P2-N171, criterion 3)", async () => {
    process.env.PREVIEW_DEPLOYS = DEPLOY;
    const repo = repoWith(stateVerifying());
    const dispatch = new FakePreviewDispatch();
    const app = appOver(repo, new FakePullRequests(), dispatch);

    const first = await call(app, "preview_reserve", {
      node: "P1-N003",
      session: VERIFY_SESSION,
      idempotencyKey: "reserve-key-1",
    });
    expect(first.isError).toBeFalsy();
    expect(dispatch.calls.length).toBe(1);

    const second = await call(app, "preview_reserve", {
      node: "P1-N003",
      session: VERIFY_SESSION,
      idempotencyKey: "reserve-key-1",
    });
    expect(second.isError).toBeFalsy();
    expect(second.structuredContent).toEqual(first.structuredContent);
    expect(dispatch.calls.length).toBe(1); // no second dispatch
  });

  describe("the five refusals (criterion 4), nothing written", () => {
    it("the call gives no session", async () => {
      process.env.PREVIEW_DEPLOYS = DEPLOY;
      const repo = repoWith(stateVerifying());
      const app = appOver(repo);
      const before = repo.commits.length;
      const result = await call(app, "preview_reserve", { node: "P1-N003" });
      expect(result.isError).toBe(true);
      expect(result.content[0]!.text).toContain("no session");
      expect(repo.commits.length).toBe(before);
    });

    it("the task holding the node records no session", async () => {
      process.env.PREVIEW_DEPLOYS = DEPLOY;
      const state = stateVerifying();
      state.tasks[1]!.session = null;
      const repo = repoWith(state);
      const app = appOver(repo);
      const result = await call(app, "preview_reserve", {
        node: "P1-N003",
        session: VERIFY_SESSION,
      });
      expect(result.isError).toBe(true);
      expect(result.content[0]!.text).toContain("records no session");
    });

    it("the node has no open task", async () => {
      process.env.PREVIEW_DEPLOYS = DEPLOY;
      const state = stateVerifying();
      state.tasks[1]!.status = "closed";
      state.tasks[1]!.closed = "2026-10-30T11:00:00Z";
      const repo = repoWith(state);
      const app = appOver(repo);
      const result = await call(app, "preview_reserve", {
        node: "P1-N003",
        session: VERIFY_SESSION,
      });
      expect(result.isError).toBe(true);
      expect(result.content[0]!.text).toContain("no open task");
    });

    it("the node's open task's step is not verify", async () => {
      process.env.PREVIEW_DEPLOYS = DEPLOY;
      const state = stateVerifying();
      state.tasks[1]!.step = "execute";
      const repo = repoWith(state);
      const app = appOver(repo);
      const result = await call(app, "preview_reserve", {
        node: "P1-N003",
        session: VERIFY_SESSION,
      });
      expect(result.isError).toBe(true);
      expect(result.content[0]!.text).toContain("not verify");
    });

    it("the node's open verify task is held by another session", async () => {
      process.env.PREVIEW_DEPLOYS = DEPLOY;
      const repo = repoWith(stateVerifying());
      const app = appOver(repo);
      const result = await call(app, "preview_reserve", {
        node: "P1-N003",
        session: OTHER_SESSION,
      });
      expect(result.isError).toBe(true);
      expect(result.content[0]!.text).toContain("held by session");
    });

    it("another task already holds the stack", async () => {
      process.env.PREVIEW_DEPLOYS = DEPLOY;
      const state = stateVerifying();
      addSecondVerifying(state);
      const repo = repoWith(state);
      const dispatch = new FakePreviewDispatch();
      const app = appOver(repo, new FakePullRequests(), dispatch);
      await call(app, "preview_reserve", {
        node: "P1-N003",
        session: VERIFY_SESSION,
      });
      const result = await call(app, "preview_reserve", {
        node: "P1-N005",
        session: OTHER_SESSION,
      });
      expect(result.isError).toBe(true);
      expect(result.content[0]!.text).toContain("held by task T002");
      expect(result.content[0]!.text).toContain("P1-N003");
      expect(dispatch.calls.length).toBe(1);
    });

    it("release from a caller whose task does not hold it, when the stack is free", async () => {
      process.env.PREVIEW_DEPLOYS = DEPLOY;
      const repo = repoWith(stateVerifying());
      const app = appOver(repo);
      const result = await call(app, "preview_reserve", {
        node: "P1-N003",
        session: VERIFY_SESSION,
        release: true,
      });
      expect(result.isError).toBe(true);
      expect(result.content[0]!.text).toContain("already free");
    });

    it("release from a caller whose task does not hold it, when another task does", async () => {
      process.env.PREVIEW_DEPLOYS = DEPLOY;
      const state = stateVerifying();
      addSecondVerifying(state);
      const repo = repoWith(state);
      const app = appOver(repo);
      await call(app, "preview_reserve", {
        node: "P1-N003",
        session: VERIFY_SESSION,
      });
      const result = await call(app, "preview_reserve", {
        node: "P1-N005",
        session: OTHER_SESSION,
        release: true,
      });
      expect(result.isError).toBe(true);
      expect(result.content[0]!.text).toContain("held by task T002");
    });

    it("the verified node's repository has no preview in PREVIEW_DEPLOYS", async () => {
      const repo = repoWith(stateVerifying());
      const app = appOver(repo);
      const result = await call(app, "preview_reserve", {
        node: "P1-N003",
        session: VERIFY_SESSION,
      });
      expect(result.isError).toBe(true);
      expect(result.content[0]!.text).toContain(
        "no preview in PREVIEW_DEPLOYS",
      );
    });

    it("PREVIEW_DEPLOYS is malformed, named as loadPreviewDeploys names it", async () => {
      process.env.PREVIEW_DEPLOYS = "not-a-valid-item";
      const repo = repoWith(stateVerifying());
      const app = appOver(repo);
      const result = await call(app, "preview_reserve", {
        node: "P1-N003",
        session: VERIFY_SESSION,
      });
      expect(result.isError).toBe(true);
      expect(result.content[0]!.text).toContain("PREVIEW_DEPLOYS");
    });
  });
});

describe("a verify claim's previewReservation (P2-N194, criterion 7)", () => {
  it("answers free when the stack has no reservation", async () => {
    process.env.PREVIEW_DEPLOYS = DEPLOY;
    const state = stateVerifying();
    state.tasks[1]!.status = "closed";
    state.tasks[1]!.closed = "2026-10-30T11:00:00Z";
    state.nodes[2]!.stage = "specified"; // re-offer the verify step
    const repo = repoWith(state);
    const app = appOver(repo);
    const opened = await call(app, "task_open", {
      nodeId: "P1-N003",
      step: "verify",
    });
    expect(opened.isError).toBeFalsy();
    expect(opened.structuredContent!.previewReservation).toMatchObject({
      repository: REPOSITORY,
      free: true,
    });
  });

  it("names the holder's task, node, session and since, and the commit it was read at", async () => {
    process.env.PREVIEW_DEPLOYS = DEPLOY;
    const state = stateVerifying();
    // A second verified node and check node, still `specified` (no
    // open task yet), in the same repository as the first — so this
    // one's own `task_open` freshly claims it.
    state.nodes.push(
      node({
        id: "P1-N004",
        title: "The second part to build",
        stage: "verifying",
        parent: "P1-N001",
      }),
      node({
        id: "P1-N005",
        title: "Verification of the second part to build",
        kind: "check",
        stage: "specified",
        parent: "P1-N004",
        outcome: "P1-N004 is verified against its outcome.",
      }),
    );
    state.tasks.push(
      task({ id: "T003", node: "P1-N004", pr: SECOND_PR, step: "execute" }),
    );
    const repo = repoWith(state);
    const dispatch = new FakePreviewDispatch();
    const app = appOver(repo, new FakePullRequests(), dispatch);
    await call(app, "preview_reserve", {
      node: "P1-N003",
      session: VERIFY_SESSION,
    });

    const opened = await call(app, "task_open", {
      nodeId: "P1-N005",
      step: "verify",
      session: OTHER_SESSION,
    });
    expect(opened.isError).toBeFalsy();
    expect(opened.structuredContent!.previewReservation).toMatchObject({
      repository: REPOSITORY,
      free: false,
      task: "T002",
      node: "P1-N003",
      session: VERIFY_SESSION,
    });
    const reservation = opened.structuredContent!.previewReservation as Record<
      string,
      unknown
    >;
    expect(reservation.since).toBeDefined();
    expect(reservation.commit).toBeDefined();
    expect(reservation.note).toContain("preview_reserve");
    // Dispatch is never made from task_open, only from preview_reserve.
    expect(dispatch.calls.length).toBe(1);
  });
});
