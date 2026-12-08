import { afterEach, describe, expect, it, vi } from "vitest";

import { CHECK_TIME_MARGIN_MS } from "../src/model/checkBudget.js";
import { StateStore } from "../src/model/store.js";
import type { HeldStateItem } from "../src/heldState/heldStateStore.js";
import { FakeRepository, FakeVersionMarker, NOW } from "./support/view.js";
import { node, stateJson } from "./support/states.js";

/**
 * The marker write and the held-state record are best-effort, like the
 * post-commit checks (P2-N171) — but unlike them, they ran unbounded in
 * time until this node: a slow or hanging S3/DynamoDB call could carry
 * `write`'s whole promise past the caller's remaining time, so the
 * Lambda is killed before an already-committed write ever answers
 * (node P2-N258, criterion 2 — "the marker, the held state" named
 * alongside the checks). This file covers the new bound: each is
 * abandoned, never awaited further, once the budget
 * (`remainingBudgetMs`, the same `CHECK_TIME_MARGIN_MS` margin the
 * checks use) runs out, and the write still answers with its commit.
 */

const PROJECT = "majodali/project-orchestrator";
const SERVICE_REPO = "majodali/project-orchestrator-service";

function baseState() {
  return {
    schema: 0,
    project: PROJECT,
    nodes: [
      node({
        id: "P2-N001",
        title: "A node that offers execute",
        stage: "specified",
        repository: SERVICE_REPO,
      }),
    ],
    tasks: [],
    decisions: [],
  };
}

function repoWithState(): FakeRepository {
  const repo = new FakeRepository();
  repo.heads.set("main", "a".repeat(40));
  repo.setFile(
    "a".repeat(40),
    "orchestration/state.json",
    stateJson(baseState()),
  );
  return repo;
}

function doWrite(store: StateStore) {
  return store.write("a write", (state) => {
    state.nodes[0]!.note = "touched";
    return { task: null, node: "P2-N001", session: null, note: "touched" };
  });
}

/** A marker whose `write` never resolves — the stand-in for an S3 call
 * that simply never comes back within the gateway's own time limit. */
function hangingMarker(): FakeVersionMarker {
  const marker = new FakeVersionMarker();
  marker.write = (): Promise<void> => new Promise(() => {});
  return marker;
}

/** A held writer whose `recordMirrored` never resolves, the same stand-in
 * as `hangingMarker` for a DynamoDB or S3 call that hangs. */
function hangingHeld(): { recordMirrored: () => Promise<void> } {
  return { recordMirrored: (): Promise<void> => new Promise(() => {}) };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("the marker and the held-state write run under a time budget too (P2-N258, criterion 2)", () => {
  it("answers the commit at once, marking markerDeferred, when the marker write never finishes within budget", async () => {
    vi.useFakeTimers();
    const repo = repoWithState();
    const marker = hangingMarker();
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
      marker,
      // remainingBudgetMs = 6000 - CHECK_TIME_MARGIN_MS (5000) = 1000ms.
      getRemainingTimeMs: () => 6000,
    });

    const resultPromise = doWrite(store);
    await vi.advanceTimersByTimeAsync(1000);
    const result = await resultPromise;

    expect(result.sha).toBeDefined();
    expect(repo.commits).toHaveLength(1);
    expect(result.markerDeferred).toBe(true);
  });

  it("answers the commit at once, marking heldStateDeferred, when the held-state record never finishes within budget", async () => {
    vi.useFakeTimers();
    const repo = repoWithState();
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
      held: hangingHeld(),
      getRemainingTimeMs: () => 6000,
    });

    const resultPromise = doWrite(store);
    await vi.advanceTimersByTimeAsync(1000);
    const result = await resultPromise;

    expect(result.sha).toBeDefined();
    expect(repo.commits).toHaveLength(1);
    expect(result.heldStateDeferred).toBe(true);
  });

  it("answers the commit at once, silent on the version, when the held-state status read never finishes within budget", async () => {
    vi.useFakeTimers();
    const repo = repoWithState();
    // `refuseIfPending` reads `status` too, before the commit (out of
    // this node's scope, so left unbounded): its one pre-commit call
    // answers fast, never hanging, so only the post-commit status read
    // this test means to exercise ever reaches the budget race.
    let calls = 0;
    const held = {
      recordMirrored: vi.fn().mockResolvedValue(undefined),
      status: (): Promise<HeldStateItem | null> => {
        calls += 1;
        return calls === 1 ? Promise.resolve(null) : new Promise(() => {});
      },
    };
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
      held,
      getRemainingTimeMs: () => 6000,
    });

    const resultPromise = doWrite(store);
    await vi.advanceTimersByTimeAsync(1000);
    const result = await resultPromise;

    expect(result.sha).toBeDefined();
    expect(result.heldVersion).toBeUndefined();
    expect(result.heldMirrored).toBeUndefined();
  });

  it("never attempts the marker write at all once the budget is already spent, and still answers the commit", async () => {
    const repo = repoWithState();
    const marker = new FakeVersionMarker();
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
      marker,
      // remainingBudgetMs = CHECK_TIME_MARGIN_MS itself -> 0 left.
      getRemainingTimeMs: () => CHECK_TIME_MARGIN_MS,
    });

    const result = await doWrite(store);

    expect(result.sha).toBeDefined();
    expect(result.markerDeferred).toBe(true);
    expect(marker.writes).toHaveLength(0);
  });

  it("writes the marker and the held state normally, with neither deferred flag set, when there is ample time", async () => {
    const repo = repoWithState();
    const marker = new FakeVersionMarker();
    const held = { recordMirrored: vi.fn().mockResolvedValue(undefined) };
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
      marker,
      held,
      getRemainingTimeMs: () => 29000,
    });

    const result = await doWrite(store);

    expect(marker.writes).toHaveLength(1);
    expect(held.recordMirrored).toHaveBeenCalledTimes(1);
    expect(result.markerDeferred).toBeUndefined();
    expect(result.heldStateDeferred).toBeUndefined();
  });

  it("answers the commit, neither flag deferred, when the marker write throws rather than hangs", async () => {
    const repo = repoWithState();
    const marker = new FakeVersionMarker();
    marker.failNextWrite = "write throttled";
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
      marker,
      getRemainingTimeMs: () => 29000,
    });

    const result = await doWrite(store);

    expect(result.sha).toBeDefined();
    // Node P2-N266 (criteria 1 and 3): the failure now also appends a
    // service-error journal line, one more commit beside the write's
    // own.
    expect(repo.commits).toHaveLength(2);
    // The failure finished (quickly) within budget; it is logged and
    // swallowed (writeMarker's own try/catch), never left running, so
    // it is not the budget-ran-out case `markerDeferred` reports.
    expect(result.markerDeferred).toBeUndefined();
    expect(marker.writes).toHaveLength(0);
  });

  it("answers the commit, neither flag deferred, when the held-state record throws rather than hangs", async () => {
    const repo = repoWithState();
    const held = {
      recordMirrored: vi.fn().mockRejectedValue(new Error("dynamo down")),
    };
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
      held,
      getRemainingTimeMs: () => 29000,
    });

    const result = await doWrite(store);

    expect(result.sha).toBeDefined();
    // Node P2-N266 (criteria 1 and 3): see the marker case above for
    // why this is now two commits.
    expect(repo.commits).toHaveLength(2);
    expect(result.heldStateDeferred).toBeUndefined();
    expect(held.recordMirrored).toHaveBeenCalledTimes(1);
  });
});
