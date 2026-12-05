/**
 * A local server for test/smokeTestWriteCheck.test.ts: the real
 * `createApp()` over Node HTTP, with a state store carrying the
 * fixture leaf node check 5 of `scripts/smoke-test.sh` exercises
 * (node P2-N134, criterion 4) — P1-N002, "Fixture leaf for a write"
 * (docs/runbook.md, "Criterion 11, second half"), `identified` and
 * offering `plan`. `FIXTURE_NODE_STAGE` (default `identified`) lets
 * the test put P1-N002 at `done` instead, so it offers no step, to
 * exercise check 5's own failure path. Every token it accepts is a
 * fake, read from the environment.
 */

import { serve } from "@hono/node-server";

import { createApp } from "../../src/httpApp.js";
import { StateStore } from "../../src/model/store.js";
import { node, stateJson } from "./states.js";
import { FakeRepository, SHA_A } from "./view.js";

export const WRITE_CHECK_PROJECT = "majodali/orchestrator-preview";

const [owner, repo] = WRITE_CHECK_PROJECT.split("/") as [string, string];
process.env.MCP_PROJECT ??= WRITE_CHECK_PROJECT;

const fixtureStage =
  (process.env.FIXTURE_NODE_STAGE as "identified" | "done" | undefined) ??
  "identified";

const fixtureNode =
  fixtureStage === "done"
    ? node({
        id: "P1-N002",
        title: "Fixture leaf for a write",
        stage: "done",
        done: "2026-10-01",
      })
    : node({
        id: "P1-N002",
        title: "Fixture leaf for a write",
        stage: "identified",
        outcome: null,
      });

const fakeRepo = new FakeRepository(owner, repo);
fakeRepo.heads.set("main", SHA_A);
fakeRepo.setFile(
  SHA_A,
  "orchestration/state.json",
  stateJson({
    schema: 0,
    project: WRITE_CHECK_PROJECT,
    nodes: [fixtureNode],
    tasks: [],
    decisions: [],
  }),
);

const app = createApp({
  state: { store: new StateStore({ reader: fakeRepo, writer: fakeRepo }) },
  view: { reader: fakeRepo },
});

serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" }, (info) => {
  console.log(`PORT ${info.port}`);
});
