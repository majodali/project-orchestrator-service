import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../src/httpApp.js";
import { HeldStateStore } from "../src/heldState/heldStateStore.js";
import { StateStore } from "../src/model/store.js";
import {
  FakeMirrorQueue,
  FakeVersionObjectStore,
  FakeVersionTable,
} from "./support/heldState.js";
import { sampleState, stateJson } from "./support/states.js";
import type { State } from "../src/model/schema.js";
import {
  FakeRepository,
  NOW,
  OWNER,
  REPO,
  SHA_A,
  validCookie,
  viewEnv,
} from "./support/view.js";

/**
 * The view's own writes recorded in the held state (node P2-N219):
 * under `HELD_STATE=mirror`, an action from the view — here, lifting
 * a hold — takes a held-state version by the same path a tool write
 * does (`StateStore.write`, src/model/store.ts), sharing one held
 * writer with every other write surface the same way production wires
 * one `getDefaultHeldStateWriter()` instance into both the view's own
 * `StateStore` (src/view/routes.ts's `projectStoreFn`) and the MCP
 * tools' (src/stateTools.ts). The guard this node changed is
 * test/viewSource.test.ts's V6/V17: see that file's own doc comment
 * for what stays out of the view's module graph.
 */

const ORIGINAL_ENV = { ...process.env };

function repoWith(state: State = sampleState()): FakeRepository {
  const repo = new FakeRepository();
  repo.heads.set("main", SHA_A);
  repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
  return repo;
}

function heldFakes(): {
  writer: HeldStateStore;
  table: FakeVersionTable;
  objects: FakeVersionObjectStore;
  queue: FakeMirrorQueue;
} {
  const table = new FakeVersionTable();
  const objects = new FakeVersionObjectStore();
  const queue = new FakeMirrorQueue();
  return {
    writer: new HeldStateStore(table, objects, queue),
    table,
    objects,
    queue,
  };
}

async function liftHold(
  app: ReturnType<typeof createApp>,
  node = "P1-N003",
): Promise<Response> {
  return app.request(`/view/${OWNER}/${REPO}/node/${node}/action`, {
    method: "POST",
    headers: {
      Cookie: validCookie(),
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      action: "lift-hold",
      note: "plan reviewed",
    }).toString(),
  });
}

beforeEach(() => viewEnv());
afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

describe("the view's own writes under HELD_STATE=mirror (P2-N219)", () => {
  it("criterion 1: a view action takes a held-state version, after the git write, through the view's own StateStore", async () => {
    const repo = repoWith();
    const { writer, table, queue } = heldFakes();
    const app = createApp({
      view: { reader: repo, writer: repo, held: writer, now: () => NOW },
    });

    const res = await liftHold(app);
    expect(res.status).toBe(200);

    const sha = repo.heads.get("main")!;
    expect(repo.commits).toHaveLength(1);
    const item = await table.read(`${OWNER}/${REPO}`);
    expect(item).not.toBeNull();
    expect(item!.version).toBe(1);
    expect(item!.mirroredVersion).toBe(1);
    expect(item!.lastMirroredSha).toBe(sha);
    expect(queue.messages).toEqual([{ owner: OWNER, repo: REPO, version: 1 }]);
  });

  it("criterion 4: one view action and one tool-style write, sharing the same held writer, mirror consecutive versions in order", async () => {
    const repo = repoWith();
    const { writer, queue } = heldFakes();
    const app = createApp({
      view: { reader: repo, writer: repo, held: writer, now: () => NOW },
    });

    // The view's own write (its own `StateStore`, built by
    // `projectStoreFn`, through the route).
    const viewRes = await liftHold(app);
    expect(viewRes.status).toBe(200);
    expect(queue.messages.map((m) => m.version)).toEqual([1]);

    // A tool-style write: its own, independent `StateStore` over the
    // same repository, sharing the same held writer — exactly as
    // `stateTools.ts`'s `store()` builds a `StateStore` distinct from
    // the view's own, both pointed at one `getDefaultHeldStateWriter()`
    // instance in production.
    const toolStore = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
      held: writer,
    });
    await toolStore.write("a tool write", (state) => {
      state.nodes.find((n) => n.id === "P1-N008")!.start = "auto";
      return {
        task: null,
        node: "P1-N008",
        session: "a-tool-session",
        note: "approved",
      };
    });

    expect(queue.messages.map((m) => m.version)).toEqual([1, 2]);
    expect(queue.messages.map((m) => `${m.owner}/${m.repo}`)).toEqual([
      `${OWNER}/${REPO}`,
      `${OWNER}/${REPO}`,
    ]);
  });

  it("criterion 3: with no held writer wired (the setting off), the view's write behaves exactly as before — only the git commit", async () => {
    const repo = repoWith();
    const app = createApp({
      view: { reader: repo, writer: repo, now: () => NOW },
    });

    const res = await liftHold(app);
    expect(res.status).toBe(200);
    expect(repo.commits).toHaveLength(1);
  });
});
